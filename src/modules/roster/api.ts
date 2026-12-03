/** Roster API — typed calls + React Query hooks. Paths follow the Module 5 spec (base already has /api/v1). */
import { useQuery } from '@tanstack/react-query';
import type { AxiosError } from 'axios';
import { http } from '@/lib/http';
import { useApiMutation } from '@/lib/query';
import { dayjs } from '@/lib/utils';
import { mapPage, viaBackend, type BePage } from '@/lib/backend';
import type { ApiErrorBody, Paginated } from '@/types/common';
import type { EmployeeRef } from '@/api/lookups';
import type {
  AssignInput,
  AssignResult,
  CoverageRule,
  CoverageRuleInput,
  FatigueRules,
  GenerateProposal,
  MyShift,
  OnCallSchedule,
  OpenShift,
  RotationPattern,
  Roster,
  RosterDetail,
  RuleIssue,
  Shift,
  ShiftInput,
  SwapRequest,
  ValidationResult,
} from './types';
import {
  dict,
  fetchRosterDetail,
  fromBeAssignment,
  fromBeCoverageRule,
  fromBeFatigue,
  fromBeOnCall,
  fromBeOpenShift,
  fromBeProposal,
  fromBeRoster,
  fromBeRotation,
  fromBeShift,
  fromBeSwap,
  fromBeValidation,
  fromBeViolation,
  latestShifts,
  ref,
  toBeCoverageRule,
  toBeFatigue,
  toBeOnCall,
  toBeRotation,
  toBeShift,
  toMyShifts,
  type BeAssignment,
  type BeCoverageRule,
  type BeFatigue,
  type BeOnCall,
  type BeOpenShift,
  type BeProposal,
  type BeRoster,
  type BeRotation,
  type BeShift,
  type BeSwap,
  type BeValidation,
} from './be';

export type SwapView = SwapRequest & { department_name?: string; validation: RuleIssue[]; can_decide: boolean };
export interface TeamRoster {
  department_id: string;
  department_name?: string;
  assignments: { id: string; employee_id: string; employee: EmployeeRef | null; date: string; shift_code: string }[];
}

export const rk = {
  all: ['roster'] as const,
  shifts: ['roster', 'shifts'] as const,
  coverage: ['roster', 'coverage-rules'] as const,
  fatigue: ['roster', 'fatigue'] as const,
  patterns: ['roster', 'patterns'] as const,
  rosters: ['roster', 'rosters'] as const,
  roster: (id: string) => ['roster', 'rosters', id] as const,
  swaps: ['roster', 'swaps'] as const,
  open: ['roster', 'open-shifts'] as const,
  oncall: ['roster', 'oncall'] as const,
  me: ['roster', 'me'] as const,
};

/** Rule-engine error details (code + whether an override with reason is allowed). Mock: field_errors.override; backend: details.overridable. */
export function ruleErrorInfo(err: unknown) {
  const e = err as AxiosError<ApiErrorBody>;
  const body = e?.response?.data?.error;
  const overridable = body?.field_errors?.override === 'allowed' || body?.details?.overridable === true;
  return { code: body?.code, message: body?.message, overridable, fieldErrors: body?.field_errors ?? (body?.details?.field_errors as Record<string, string> | undefined) };
}

/* ---------- Shifts ---------- */
export const useShifts = (status?: string) =>
  useQuery({
    queryKey: [...rk.shifts, status ?? 'all'],
    queryFn: () =>
      viaBackend(
        async () => (await http.get<Shift[]>('/shifts', { params: { status } })).data,
        async () => {
          const rows = (await http.get<BeShift[]>('/shifts', { params: { include_inactive: true } })).data;
          return latestShifts(rows).map(fromBeShift).filter((s) => !status || s.status === status);
        },
      ),
    staleTime: 60_000,
  });
export const useSaveShift = () =>
  useApiMutation(
    (v: { id?: string; data: Partial<ShiftInput> & { status?: Shift['status'] } }) =>
      viaBackend(
        () => (v.id ? http.patch<Shift>(`/shifts/${v.id}`, v.data) : http.post<Shift>('/shifts', v.data)).then((r) => r.data),
        async () => {
          const body = toBeShift(v.data);
          const r = v.id ? await http.patch<BeShift>(`/shifts/${v.id}`, body) : await http.post<BeShift>('/shifts', body);
          return fromBeShift(r.data);
        },
      ),
    { success: 'Shift saved', invalidate: [rk.shifts], silentError: true },
  );

/* ---------- Coverage rules ---------- */
export const useCoverageRules = (departmentId?: string) =>
  useQuery({
    queryKey: [...rk.coverage, departmentId ?? 'all'],
    queryFn: () =>
      viaBackend(
        async () => (await http.get<(CoverageRule & { department_name?: string })[]>('/coverage-rules', { params: { department_id: departmentId } })).data,
        async () => {
          const [rows, d] = await Promise.all([http.get<BeCoverageRule[]>('/coverage-rules', { params: { department_id: departmentId } }).then((r) => r.data), dict()]);
          return Promise.all(rows.map((r) => fromBeCoverageRule(r, d)));
        },
      ),
  });
export const useSaveCoverageRule = () =>
  useApiMutation(
    (v: { id?: string; data: CoverageRuleInput }) =>
      viaBackend(
        () => (v.id ? http.patch(`/coverage-rules/${v.id}`, v.data) : http.post('/coverage-rules', v.data)).then((r) => r.data),
        async () => {
          const body = toBeCoverageRule(v.data, await dict());
          // department is fixed for an existing rule (PATCH changes the slot's values only)
          const r = v.id ? await http.patch(`/coverage-rules/${v.id}`, { ...body, department_id: undefined }) : await http.post('/coverage-rules', body);
          return r.data;
        },
      ),
    { success: 'Coverage rule saved', invalidate: [rk.coverage, rk.rosters], silentError: true },
  );
export const useDeleteCoverageRule = () => useApiMutation((id: string) => http.delete(`/coverage-rules/${id}`).then((r) => r.data), { success: 'Coverage rule deleted', invalidate: [rk.coverage, rk.rosters] });

/* ---------- Fatigue ---------- */
export const useFatigueRules = () =>
  useQuery({
    queryKey: rk.fatigue,
    queryFn: () =>
      viaBackend(
        async () => (await http.get<FatigueRules>('/fatigue-rules')).data,
        async () => fromBeFatigue((await http.get<BeFatigue>('/fatigue-rules')).data),
      ),
  });
export const useSaveFatigueRules = () =>
  useApiMutation(
    (v: Partial<FatigueRules>) =>
      viaBackend(
        () => http.put<FatigueRules>('/fatigue-rules', v).then((r) => r.data),
        async () => fromBeFatigue((await http.put<BeFatigue>('/fatigue-rules', toBeFatigue(v))).data),
      ),
    { success: 'Fatigue rules saved', invalidate: [rk.fatigue, rk.rosters], silentError: true },
  );

/* ---------- Rotation patterns ---------- */
export const usePatterns = (departmentId?: string) =>
  useQuery({
    queryKey: [...rk.patterns, departmentId ?? 'all'],
    queryFn: () =>
      viaBackend(
        async () => (await http.get<RotationPattern[]>('/rotation-patterns', { params: { department_id: departmentId } })).data,
        async () => (await http.get<BeRotation[]>('/rotation-patterns', { params: { department_id: departmentId } })).data.map(fromBeRotation),
      ),
  });
export const useSavePattern = () =>
  useApiMutation(
    (v: { id?: string; data: Partial<RotationPattern> }) =>
      viaBackend(
        () => (v.id ? http.patch(`/rotation-patterns/${v.id}`, v.data) : http.post('/rotation-patterns', v.data)).then((r) => r.data),
        async () => {
          const body = toBeRotation(v.data);
          return fromBeRotation((v.id ? await http.patch<BeRotation>(`/rotation-patterns/${v.id}`, body) : await http.post<BeRotation>('/rotation-patterns', body)).data);
        },
      ),
    { success: 'Rotation pattern saved', invalidate: [rk.patterns], silentError: true },
  );
export const useDeletePattern = () => useApiMutation((id: string) => http.delete(`/rotation-patterns/${id}`).then((r) => r.data), { success: 'Pattern deleted', invalidate: [rk.patterns] });

/* ---------- Rosters ---------- */
export const useRosters = (params: { department_id?: string; status?: string } = {}) =>
  useQuery({
    queryKey: [...rk.rosters, 'list', params],
    queryFn: () =>
      viaBackend(
        async () => (await http.get<Paginated<Roster>>('/rosters', { params })).data,
        async () => {
          const [page, d] = await Promise.all([http.get<BePage<BeRoster>>('/rosters', { params: { ...params, page_size: 100 } }).then((r) => r.data), dict()]);
          return mapPage(page, (r) => fromBeRoster(r, d));
        },
      ),
  });
export const useCreateRoster = () =>
  useApiMutation(
    (v: { department_id: string; period_type: 'week' | 'month'; start_date: string }) =>
      viaBackend(
        () => http.post<Roster>('/rosters', v).then((r) => r.data),
        async () => {
          const start = dayjs(v.start_date);
          const end = v.period_type === 'month' ? start.add(1, 'month').subtract(1, 'day') : start.add(6, 'day');
          const r = await http.post<BeRoster>('/rosters', { department_id: v.department_id, period_start: v.start_date, period_end: end.format('YYYY-MM-DD') });
          return fromBeRoster(r.data, await dict());
        },
      ),
    { success: 'Roster created', invalidate: [rk.rosters], silentError: true },
  );
export const getRoster = (id: string) =>
  viaBackend(
    async () => (await http.get<RosterDetail>(`/rosters/${id}`)).data,
    () => fetchRosterDetail(id),
  );
export const useRoster = (id?: string) => useQuery({ queryKey: rk.roster(id ?? ''), queryFn: () => getRoster(id!), enabled: !!id });

export const assignShift = (rosterId: string, v: AssignInput) =>
  viaBackend(
    () => http.post<AssignResult>(`/rosters/${rosterId}/assignments`, v).then((r) => r.data),
    async () => {
      const { data } = await http.post<BeAssignment>(`/rosters/${rosterId}/assignments`, v);
      return { assignment: fromBeAssignment(data), warnings: (data.overrides ?? []).map((o) => ({ ...fromBeViolation(o), overridden: true })) };
    },
  );
export const removeAssignment = (rosterId: string, assignmentId: string, acknowledge: boolean) =>
  viaBackend(
    () => http.delete<{ ok: true; warnings: RuleIssue[] }>(`/rosters/${rosterId}/assignments/${assignmentId}`, { params: { acknowledge_published: acknowledge ? 'true' : undefined } }).then((r) => r.data),
    async () => {
      await http.delete(`/assignments/${assignmentId}`, { params: { change_reason: acknowledge ? 'Tracked edit of published roster' : undefined } });
      return { ok: true as const, warnings: [] as RuleIssue[] };
    },
  );
export const validateRoster = (rosterId: string) =>
  viaBackend(
    () => http.get<ValidationResult>(`/rosters/${rosterId}/validate`).then((r) => r.data),
    async () => fromBeValidation((await http.get<BeValidation>(`/rosters/${rosterId}/validate`)).data),
  );

export const useGenerate = (rosterId: string) =>
  useApiMutation((v: { mode: 'rotation' | 'auto'; pattern_id?: string; keep_existing: boolean }) =>
    viaBackend(
      () => http.post<GenerateProposal>(`/rosters/${rosterId}/generate`, v).then((r) => r.data),
      async () => fromBeProposal((await http.post<BeProposal>(`/rosters/${rosterId}/generate`, { mode: v.mode, pattern_id: v.pattern_id, replace_existing: !v.keep_existing, proposal: true })).data),
    ),
  );
export const useCommitProposal = (rosterId: string) =>
  useApiMutation(
    (jobId: string) =>
      viaBackend(
        () => http.post<RosterDetail>(`/rosters/${rosterId}/generate/${jobId}/commit`).then((r) => r.data),
        async () => {
          await http.post(`/rosters/${rosterId}/generate/${jobId}/commit`);
          return fetchRosterDetail(rosterId);
        },
      ),
    { success: 'Proposal applied to the draft roster', invalidate: [rk.rosters] },
  );
export const discardProposal = (rosterId: string, jobId: string) => http.post(`/rosters/${rosterId}/generate/${jobId}/discard`).then((r) => r.data);
export const usePublishRoster = (rosterId: string) =>
  useApiMutation(
    (v: { version: number; override_reason?: string }) =>
      viaBackend(
        () => http.post<Roster>(`/rosters/${rosterId}/publish`, v).then((r) => r.data),
        async () => fromBeRoster((await http.post<BeRoster>(`/rosters/${rosterId}/publish`, v)).data, await dict()),
      ),
    { success: 'Roster published — staff have been notified', invalidate: [rk.rosters], silentError: true },
  );

/* ---------- Self-service ---------- */
export const useMyShifts = (from?: string, to?: string) =>
  useQuery({
    queryKey: [...rk.me, 'shifts', from, to],
    queryFn: () =>
      viaBackend(
        async () => (await http.get<MyShift[]>('/rosters/me', { params: { from, to } })).data,
        async () => toMyShifts((await http.get<BeAssignment[]>('/rosters/me', { params: { date_from: from, date_to: to } })).data),
      ),
  });
export const useTeamRoster = (from?: string, to?: string, enabled = true) =>
  useQuery({
    queryKey: [...rk.me, 'team', from, to],
    queryFn: () =>
      viaBackend(
        async () => (await http.get<TeamRoster>('/rosters/team', { params: { from, to } })).data,
        async () => {
          const params = { date_from: from ?? dayjs().format('YYYY-MM-DD'), date_to: to ?? dayjs().add(28, 'day').format('YYYY-MM-DD') };
          const [rows, d] = await Promise.all([http.get<BeAssignment[]>('/rosters/team', { params }).then((r) => r.data), dict()]);
          const depId = rows[0]?.department_id ?? '';
          return {
            department_id: depId,
            department_name: d.dept.get(depId)?.name,
            assignments: rows
              .filter((a) => a.status === 'assigned' && a.type !== 'off')
              .map((a) => ({ id: a.id, employee_id: a.employee_id, employee: ref(a.employee_id, a.employee, d), date: a.date, shift_code: a.shift_code })),
          };
        },
      ),
    enabled,
  });

/* ---------- Swaps ---------- */
export const useSwaps = (view: 'mine' | 'manage', status?: string) =>
  useQuery({
    queryKey: [...rk.swaps, view, status ?? 'all'],
    queryFn: () =>
      viaBackend(
        async () => (await http.get<SwapView[]>('/swaps', { params: { view, status } })).data,
        async () => {
          const [rows, d] = await Promise.all([http.get<BeSwap[]>('/swaps', { params: { view, status } }).then((r) => r.data), dict()]);
          return rows.map((s) => fromBeSwap(s, d));
        },
      ),
  });
export const useRequestSwap = () =>
  useApiMutation(
    (v: { from_assignment_id: string; to_assignment_id: string; reason?: string }) =>
      viaBackend(
        () => http.post<SwapView>('/swaps', v).then((r) => r.data),
        async () => fromBeSwap((await http.post<BeSwap>('/swaps', v)).data, await dict()),
      ),
    { success: 'Swap request sent to your colleague', invalidate: [rk.swaps] },
  );
/** Backend: decline = accept{accept:false}, reject = approve{accept:false}. */
const SWAP_BE: Record<'accept' | 'decline' | 'cancel' | 'approve' | 'reject', { path: string; accept?: boolean }> = {
  accept: { path: 'accept', accept: true },
  decline: { path: 'accept', accept: false },
  cancel: { path: 'cancel' },
  approve: { path: 'approve', accept: true },
  reject: { path: 'approve', accept: false },
};
export const useSwapAction = () =>
  useApiMutation(
    (v: { id: string; action: 'accept' | 'decline' | 'cancel' | 'approve' | 'reject'; reason?: string; comment?: string }) =>
      viaBackend(
        () => http.post<SwapView>(`/swaps/${v.id}/${v.action}`, { reason: v.reason, comment: v.comment }).then((r) => r.data),
        async () => {
          const m = SWAP_BE[v.action];
          const body = m.accept === undefined ? {} : { accept: m.accept, comment: v.comment ?? v.reason };
          return fromBeSwap((await http.post<BeSwap>(`/swaps/${v.id}/${m.path}`, body)).data, await dict());
        },
      ),
    {
      success: (d) => `Swap ${d.status === 'requested' ? 'updated' : d.status}`,
      invalidate: [rk.swaps, rk.rosters, rk.me, ['approvals']],
    },
  );

/* ---------- Open shifts ---------- */
export type OpenShiftView = OpenShift;
export const useOpenShifts = (view: 'mine' | 'manage', status?: string) =>
  useQuery({
    queryKey: [...rk.open, view, status ?? 'all'],
    queryFn: () =>
      viaBackend(
        async () => (await http.get<OpenShift[]>('/open-shifts', { params: { view, status } })).data,
        async () => {
          const [rows, d] = await Promise.all([http.get<BeOpenShift[]>('/open-shifts', { params: { view, status: status ?? 'all' } }).then((r) => r.data), dict()]);
          return rows.map((o) => fromBeOpenShift(o, d));
        },
      ),
  });
export const useCreateOpenShift = () =>
  useApiMutation(
    (v: { roster_id: string; date: string; shift_code: string; eligibility: OpenShift['eligibility']; note?: string }) =>
      viaBackend(
        () => http.post<OpenShift>('/open-shifts', v).then((r) => r.data),
        async () => {
          const body = { roster_id: v.roster_id, date: v.date, shift_code: v.shift_code, cadre: v.eligibility.cadre || null, designation_ids: v.eligibility.designation_ids ?? [], note: v.note || null };
          return fromBeOpenShift((await http.post<BeOpenShift>('/open-shifts', body)).data, await dict());
        },
      ),
    { success: 'Open shift published to eligible staff', invalidate: [rk.open], silentError: true },
  );
export const useOpenShiftAction = () =>
  useApiMutation(
    (v: { id: string; action: 'volunteer' | 'withdraw' | 'confirm' | 'escalate' | 'cancel'; employee_id?: string }) =>
      viaBackend(
        () => http.post<OpenShift>(`/open-shifts/${v.id}/${v.action}`, { employee_id: v.employee_id }).then((r) => r.data),
        async () => fromBeOpenShift((await http.post<BeOpenShift>(`/open-shifts/${v.id}/${v.action}`, v.action === 'confirm' ? { employee_id: v.employee_id } : {})).data, await dict()),
      ),
    {
      success: (d) => (d.status === 'filled' ? 'Open shift filled' : d.status === 'escalated' ? 'Escalated for manual assignment' : d.status === 'cancelled' ? 'Open shift cancelled' : 'Updated'),
      invalidate: [rk.open, rk.rosters, rk.me],
    },
  );

/* ---------- On-call (backend: /oncall with business date + local window) ---------- */
export type OnCallView = OnCallSchedule;
export const useOnCall = (view: 'mine' | 'manage', params: { department_id?: string; from?: string; to?: string } = {}) =>
  useQuery({
    queryKey: [...rk.oncall, view, params],
    queryFn: () =>
      viaBackend(
        async () => (await http.get<OnCallSchedule[]>('/on-call', { params: { view, ...params } })).data,
        async () => {
          const [rows, d] = await Promise.all([
            http.get<BeOnCall[]>('/oncall', { params: { view, department_id: params.department_id, date_from: params.from, date_to: params.to } }).then((r) => r.data),
            dict(),
          ]);
          return rows.map((o) => fromBeOnCall(o, d));
        },
      ),
  });
export const useCreateOnCall = () =>
  useApiMutation(
    (v: { department_id: string; employee_id: string; start: string; end: string; note?: string }) =>
      viaBackend(
        () => http.post<OnCallSchedule>('/on-call', v).then((r) => r.data),
        async () => fromBeOnCall((await http.post<BeOnCall>('/oncall', toBeOnCall(v))).data, await dict()),
      ),
    { success: 'On-call scheduled — employee notified', invalidate: [rk.oncall], silentError: true },
  );
export const useUpdateOnCall = () =>
  useApiMutation(
    (v: { id: string; status: OnCallSchedule['status']; note?: string }) =>
      viaBackend(
        () => http.patch<OnCallSchedule>(`/on-call/${v.id}`, v).then((r) => r.data),
        async () => fromBeOnCall((await http.patch<BeOnCall>(`/oncall/${v.id}`, { status: v.status, note: v.note })).data, await dict()),
      ),
    { success: (d) => `On-call ${d.status.replace('_', ' ')}`, invalidate: [rk.oncall] },
  );
