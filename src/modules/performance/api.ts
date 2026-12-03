/** Performance Management — typed API + React Query hooks. Paths per spec §7 (/perf/*).
 *  Every call has a mock and a real-backend implementation (viaBackend); backend shapes are mapped in ./be.ts. */
import { useQuery } from '@tanstack/react-query';
import { http } from '@/lib/http';
import { useApiMutation } from '@/lib/query';
import { mapPage, viaBackend, type BePage } from '@/lib/backend';
import { dayjs } from '@/lib/utils';
import type { Paginated } from '@/types/common';
import type {
  Appraisal,
  AppraisalDetail,
  CalibrationData,
  Cycle,
  CycleInput,
  Goal,
  GoalSetInput,
  MyFeedbackRequest,
  Outcome,
  OutcomeType,
  PerfDashboard,
  PersonOption,
  ProbationDecisionValue,
  ProbationReview,
  Scores,
  Training,
  TrainingRecord,
} from './types';
import {
  beStage,
  fromCycleInput,
  fromGoalDraft,
  fromScores,
  fromTraining,
  toAppraisal,
  toBeDecision,
  toCalibration,
  toCycle,
  toDashboard,
  toFeedbackRequest,
  toFeedbackView,
  toGoal,
  toOutcome,
  toPerson,
  toPipOutcome,
  toProbation,
  toRecord,
  toTraining,
  type BeAppraisal,
  type BeCalibration,
  type BeCycle,
  type BeDashboard,
  type BeFeedbackList,
  type BeFeedbackRequest,
  type BeGoal,
  type BeOutcome,
  type BePip,
  type BeProbation,
  type BeRef,
  type BeTraining,
  type BeTrainingRecord,
} from './be';

type Params = Record<string, string | number | undefined>;
const clean = (p: Params) => Object.fromEntries(Object.entries(p).filter(([, v]) => v !== undefined && v !== ''));

export const perfKeys = {
  all: ['perf'] as const,
  dashboard: ['perf', 'dashboard'] as const,
  people: (p: Params) => ['perf', 'people', p] as const,
  cycles: ['perf', 'cycles'] as const,
  goals: ['perf', 'goals'] as const,
  appraisals: ['perf', 'appraisals'] as const,
  appraisal: (id: string) => ['perf', 'appraisals', 'detail', id] as const,
  feedbackRequests: ['perf', 'feedback-requests'] as const,
  calibration: ['perf', 'calibration'] as const,
  probation: ['perf', 'probation'] as const,
  trainings: ['perf', 'trainings'] as const,
  records: ['perf', 'training-records'] as const,
  outcomes: ['perf', 'outcomes'] as const,
};

/* ---------- backend helpers ---------- */

/** Client-side pagination for backend lists that return plain arrays. */
function pageOf<T>(rows: T[], p: Params): Paginated<T> {
  const page = Number(p.page ?? 1) || 1;
  const size = Number(p.page_size ?? 25) || 25;
  return { items: rows.slice((page - 1) * size, page * size), total: rows.length, page, page_size: size };
}

const textMatch = (q: string | number | undefined, ...vals: (string | undefined | null)[]) =>
  !q || vals.some((v) => (v ?? '').toLowerCase().includes(String(q).toLowerCase()));

/** Reject like an axios error so callers' apiErrorCode/apiErrorMessage keep working. */
const apiError = (status: number, code: string, message: string) => Promise.reject({ response: { status, data: { error: { code, message } } } });

async function beAppraisalDetail(id: string): Promise<AppraisalDetail> {
  const a = (await http.get<BeAppraisal>(`/perf/appraisals/${id}`)).data;
  const [cy, goals, fb, outcome] = await Promise.all([
    http.get<BeCycle>(`/perf/cycles/${a.cycle_id}`).then((r) => r.data),
    http
      .get<BeGoal[]>('/perf/goals', { params: { cycle_id: a.cycle_id, employee_id: a.employee_id } })
      .then((r) => r.data)
      .catch(() => [] as BeGoal[]),
    http
      .get<BeFeedbackList>(`/perf/appraisals/${id}/feedback`)
      .then((r) => r.data)
      .catch(() => null),
    a.outcome_id ? beOutcomeFor(a.employee_id, a.outcome_id) : Promise.resolve(null),
  ]);
  const cycle = toCycle(cy);
  const base = toAppraisal(a);
  return {
    ...base,
    cycle,
    goals: goals.map(toGoal),
    // The server only returns 360 feedback to HR (raw, audited) and the manager (consolidated); otherwise hidden.
    feedback: toFeedbackView(fb, base.feedback_requests.length, cycle.anonymous_360),
    permissions: a.permissions ?? { self: false, review: false, request_feedback: false, close_feedback: false, calibrate: false, signoff: false, acknowledge: false, outcome: false, reasons: {} },
    outcome,
  };
}

async function beOutcomeFor(employeeId: string, outcomeId: string): Promise<Outcome | null> {
  const [outs, pips] = await Promise.all([
    http.get<BeOutcome[]>('/perf/outcomes', { params: { employee_id: employeeId } }).then((r) => r.data).catch(() => [] as BeOutcome[]),
    http.get<BePip[]>('/perf/pips', { params: { employee_id: employeeId } }).then((r) => r.data).catch(() => [] as BePip[]),
  ]);
  const o = outs.find((x) => x.id === outcomeId);
  if (o) return toOutcome(o);
  const p = pips.find((x) => x.id === outcomeId);
  return p ? toPipOutcome(p) : null;
}

/** Frontend appraisal action body → backend request. */
async function beAppraisalAction(id: string, action: string, body: Record<string, unknown>): Promise<Appraisal> {
  let payload: Record<string, unknown> | undefined = body;
  if (action === 'self') payload = { criteria_scores: fromScores(body.scores as Scores), comments: body.comments };
  else if (action === 'review') {
    const scores = body.scores as Scores;
    const a = (await http.get<BeAppraisal>(`/perf/appraisals/${id}`)).data;
    const [cy, goals] = await Promise.all([
      http.get<BeCycle>(`/perf/cycles/${a.cycle_id}`).then((r) => r.data),
      http.get<BeGoal[]>('/perf/goals', { params: { cycle_id: a.cycle_id, employee_id: a.employee_id } }).then((r) => r.data),
    ]);
    const gc = cy.criteria.find((c) => c.kind === 'goals');
    const gScore = gc ? scores[gc.code] : undefined;
    payload = {
      criteria_scores: fromScores(Object.fromEntries(Object.entries(scores).filter(([k]) => k !== gc?.code))),
      // The goals criterion is rolled up from per-goal scores: the manager's goals rating applies to each goal
      // (automatic KPIs with an actual value are still computed by the server).
      goal_scores: gScore === undefined ? [] : goals.filter((g) => !g.kpi || g.kpi.source === 'manual' || g.kpi.missing || g.kpi.actual == null).map((g) => ({ goal_id: g.id, score: gScore })),
      comments: body.comments,
    };
  } else if (action === 'feedback-requests') payload = { reviewers: ((body.reviewer_ids as string[]) ?? []).map((employee_id) => ({ employee_id })) };
  else if (action === 'calibrate') payload = { adjusted_rating: body.adjusted_rating, reason: body.note };
  else if (action === 'feedback/close') payload = undefined;
  const res = await http.post<BeAppraisal | { requested: number }>(`/perf/appraisals/${id}/${action}`, payload ?? {});
  if (action === 'feedback-requests') return toAppraisal((await http.get<BeAppraisal>(`/perf/appraisals/${id}`)).data);
  return toAppraisal(res.data as BeAppraisal);
}

/* ---------- Queries ---------- */

export const usePerfDashboard = () =>
  useQuery({
    queryKey: perfKeys.dashboard,
    queryFn: () =>
      viaBackend(
        async () => (await http.get<PerfDashboard>('/perf/dashboard')).data,
        async () => toDashboard((await http.get<BeDashboard>('/perf/dashboard')).data),
      ),
  });

export const usePeople = (p: Params = {}, enabled = true) =>
  useQuery({
    queryKey: perfKeys.people(p),
    queryFn: () =>
      viaBackend(
        async () => (await http.get<PersonOption[]>('/perf/people', { params: clean(p) })).data,
        async () => (await http.get<BeRef[]>('/perf/people', { params: clean(p) })).data.map(toPerson),
      ),
    enabled,
    staleTime: 60_000,
  });

export const useCycles = () =>
  useQuery({
    queryKey: perfKeys.cycles,
    queryFn: () =>
      viaBackend(
        async () => (await http.get<Cycle[]>('/perf/cycles')).data,
        async () => (await http.get<BePage<BeCycle>>('/perf/cycles', { params: { page_size: 200 } })).data.items.map(toCycle),
      ),
  });

export const useGoals = (p: Params, enabled = true) =>
  useQuery({
    queryKey: [...perfKeys.goals, p],
    queryFn: () =>
      viaBackend(
        async () => (await http.get<Goal[]>('/perf/goals', { params: clean(p) })).data,
        async () => {
          const { level, ...rest } = p;
          const params = clean({ ...rest, scope: level === 'organisation' ? 'department' : level });
          return (await http.get<BeGoal[]>('/perf/goals', { params })).data.map(toGoal);
        },
      ),
    enabled,
  });

export const useMyGoals = (cycleId?: string) =>
  useQuery({
    queryKey: [...perfKeys.goals, 'me', cycleId ?? ''],
    queryFn: () =>
      viaBackend(
        async () => (await http.get<Goal[]>('/perf/goals/me', { params: clean({ cycle_id: cycleId }) })).data,
        async () => (await http.get<BeGoal[]>('/perf/goals/me', { params: clean({ cycle_id: cycleId }) })).data.map(toGoal),
      ),
  });

export const useTeamAppraisals = (p: Params) =>
  useQuery({
    queryKey: [...perfKeys.appraisals, 'team', p],
    queryFn: () =>
      viaBackend(
        async () => (await http.get<Paginated<Appraisal>>('/perf/appraisals/team', { params: clean(p) })).data,
        async () => {
          const params = clean({ ...p, stage: p.stage ? beStage(String(p.stage)) : undefined });
          return mapPage((await http.get<BePage<BeAppraisal>>('/perf/appraisals/team', { params })).data, toAppraisal);
        },
      ),
    placeholderData: (prev) => prev,
  });

export const useMyAppraisals = () =>
  useQuery({
    queryKey: [...perfKeys.appraisals, 'me'],
    queryFn: () =>
      viaBackend(
        async () => (await http.get<Appraisal[]>('/perf/appraisals/me')).data,
        async () => (await http.get<BeAppraisal[]>('/perf/appraisals/me')).data.map(toAppraisal),
      ),
  });

export const useAppraisal = (id?: string) =>
  useQuery({
    queryKey: perfKeys.appraisal(id ?? ''),
    queryFn: () =>
      viaBackend(
        async () => (await http.get<AppraisalDetail>(`/perf/appraisals/${id}`)).data,
        () => beAppraisalDetail(id!),
      ),
    enabled: !!id,
  });

export const useMyFeedbackRequests = () =>
  useQuery({
    queryKey: perfKeys.feedbackRequests,
    queryFn: () =>
      viaBackend(
        async () => (await http.get<(MyFeedbackRequest & { cycle_status?: string })[]>('/perf/feedback/requests')).data,
        async () => (await http.get<BeFeedbackRequest[]>('/perf/feedback/requests')).data.map(toFeedbackRequest),
      ),
  });

export const useCalibration = (p: Params) =>
  useQuery({
    queryKey: [...perfKeys.calibration, p],
    queryFn: () =>
      viaBackend(
        async () => (await http.get<CalibrationData>('/perf/calibration', { params: clean(p) })).data,
        async () => toCalibration((await http.get<BeCalibration>('/perf/calibration', { params: clean(p) })).data),
      ),
  });

export const useProbation = (p: Params) =>
  useQuery({
    queryKey: [...perfKeys.probation, p],
    queryFn: () =>
      viaBackend(
        async () => (await http.get<Paginated<ProbationReview>>('/perf/probation', { params: clean({ page_size: 100, ...p }) })).data,
        async () => {
          const status = p.status === 'open' ? 'pending,recommended' : undefined;
          const { data } = await http.get<BePage<BeProbation>>('/perf/probation', { params: clean({ page_size: 200, status }) });
          const rows = data.items
            .map(toProbation)
            .filter((r) => !p.status || p.status === 'open' || r.status === p.status)
            .filter((r) => textMatch(p.q, r.employee?.name, r.employee?.employee_code))
            .sort((a, b) => a.days_to_end - b.days_to_end);
          return pageOf(rows, { page_size: 100, ...p });
        },
      ),
  });

export const useTrainings = () =>
  useQuery({
    queryKey: perfKeys.trainings,
    queryFn: () =>
      viaBackend(
        async () => (await http.get<Training[]>('/perf/trainings')).data,
        async () => (await http.get<BeTraining[]>('/perf/trainings')).data.map(toTraining),
      ),
  });

const RANK = ['expired', 'overdue', 'expiring', 'assigned', 'valid'];

export const useTrainingRecords = (p: Params) =>
  useQuery({
    queryKey: [...perfKeys.records, p],
    queryFn: () =>
      viaBackend(
        async () => (await http.get<Paginated<TrainingRecord>>('/perf/training-records', { params: clean(p) })).data,
        async () => {
          const { data } = await http.get<BeTrainingRecord[]>('/perf/training-records', { params: clean({ employee_id: p.employee_id, training_id: p.training_id }) });
          const rows = data
            .filter((r) => r.status !== 'cancelled')
            .filter((r) => !p.department_id || r.employee?.department_id === p.department_id)
            .map(toRecord)
            .filter((r) => !p.status || (p.status === 'attention' ? ['overdue', 'expired', 'expiring'].includes(r.status) : p.status === 'lapsed' ? ['overdue', 'expired'].includes(r.status) : r.status === p.status))
            .filter((r) => p.mandatory !== '1' || r.mandatory_clinical)
            .filter((r) => textMatch(p.q, r.employee?.name, r.employee?.employee_code, r.training_name))
            .sort((a, b) => RANK.indexOf(a.status) - RANK.indexOf(b.status) || (a.days_to_expiry ?? 9999) - (b.days_to_expiry ?? 9999));
          return pageOf(rows, p);
        },
      ),
    placeholderData: (prev) => prev,
  });

export const useMyTraining = () =>
  useQuery({
    queryKey: [...perfKeys.records, 'me'],
    queryFn: () =>
      viaBackend(
        async () => (await http.get<TrainingRecord[]>('/perf/training-records/me')).data,
        async () => (await http.get<BeTrainingRecord[]>('/perf/training-records/me')).data.filter((r) => r.status !== 'cancelled').map(toRecord),
      ),
  });

export const useOutcomes = (p: Params) =>
  useQuery({
    queryKey: [...perfKeys.outcomes, p],
    queryFn: () =>
      viaBackend(
        async () => (await http.get<Paginated<Outcome>>('/perf/outcomes', { params: clean({ page_size: 100, ...p }) })).data,
        async () => {
          // Increments/promotions live in /perf/outcomes; PIPs in /perf/pips — the UI lists both as outcomes.
          const [outs, pips] = await Promise.all([
            p.type === 'pip' ? Promise.resolve([] as BeOutcome[]) : http.get<BeOutcome[]>('/perf/outcomes', { params: clean({ type: p.type }) }).then((r) => r.data).catch(() => [] as BeOutcome[]),
            p.type && p.type !== 'pip' ? Promise.resolve([] as BePip[]) : http.get<BePip[]>('/perf/pips').then((r) => r.data),
          ]);
          const rows = [...outs.map(toOutcome), ...pips.map(toPipOutcome)].sort((a, b) => (b.created_at > a.created_at ? 1 : -1));
          return pageOf(rows, { page_size: 100, ...p });
        },
      ),
  });

/* ---------- Mutations ---------- */

const inv = (...k: readonly (readonly unknown[])[]) => k.map((x) => [...x]);

export const useSaveCycle = (onSuccess?: (c: Cycle) => void) =>
  useApiMutation(
    (v: { id?: string; data: Partial<CycleInput> }) =>
      viaBackend(
        async () => (v.id ? (await http.patch<Cycle>(`/perf/cycles/${v.id}`, v.data)).data : (await http.post<Cycle>('/perf/cycles', v.data)).data),
        async () => {
          if (!v.id) return toCycle((await http.post<BeCycle>('/perf/cycles', fromCycleInput(v.data, true))).data);
          const cur = (await http.get<BeCycle>(`/perf/cycles/${v.id}`)).data;
          const body = fromCycleInput(v.data, false);
          if (cur.status !== 'draft') {
            // criteria and rating scale are frozen once a cycle is open (server: CYCLE_IN_PROGRESS)
            delete body.criteria;
            delete body.rating_scale;
          }
          return toCycle((await http.patch<BeCycle>(`/perf/cycles/${v.id}`, { ...body, version: cur.version })).data);
        },
      ),
    { success: 'Cycle saved', invalidate: inv(perfKeys.cycles), onSuccess: (d) => onSuccess?.(d), silentError: true },
  );

export const useLaunchCycle = () =>
  useApiMutation(
    (id: string) =>
      viaBackend(
        async () => (await http.post<Cycle & { created: number }>(`/perf/cycles/${id}/launch`)).data,
        async () => {
          const { data } = await http.post<BeCycle & { appraisals_created: number }>(`/perf/cycles/${id}/start`);
          return { ...toCycle(data), created: data.appraisals_created };
        },
      ),
    { success: (d) => `Cycle launched — ${d.created} appraisal(s) created`, invalidate: inv(perfKeys.all) },
  );

export const useLockCycle = () =>
  useApiMutation(
    (v: { id: string; force?: boolean }) =>
      viaBackend(
        async () => (await http.post<Cycle>(`/perf/cycles/${v.id}/lock`, { force: v.force })).data,
        async () => {
          // Backend: an open cycle is closed first, then locked.
          const cur = (await http.get<BeCycle>(`/perf/cycles/${v.id}`)).data;
          if (cur.status === 'open') {
            const by = cur.stats?.by_stage ?? {};
            const open = (cur.stats?.total ?? 0) - (by.acknowledgement ?? 0) - (by.completed ?? 0);
            if (open > 0 && !v.force) return apiError(409, 'APPRAISALS_INCOMPLETE', `${open} appraisal(s) are not yet signed off. Finalise them before locking.`);
            await http.post(`/perf/cycles/${v.id}/close`);
          }
          return toCycle((await http.post<BeCycle>(`/perf/cycles/${v.id}/lock`)).data);
        },
      ),
    { success: 'Cycle locked — history is now immutable', invalidate: inv(perfKeys.all) },
  );

export const useSaveGoals = (onSuccess?: () => void) =>
  useApiMutation(
    (v: GoalSetInput) =>
      viaBackend(
        async () => (await http.post<Goal[]>('/perf/goals', v)).data,
        async () => {
          if (v.level === 'individual') {
            const { data } = await http.post<BeGoal[]>('/perf/goals/bulk', { cycle_id: v.cycle_id, employee_id: v.employee_id, goals: v.goals.map(fromGoalDraft) });
            return data.map(toGoal);
          }
          if (!v.department_id) return apiError(422, 'VALIDATION_ERROR', 'Choose a department for department goals.');
          // Department goal set: update kept goals, add new ones, withdraw removed ones.
          const existing = (await http.get<BeGoal[]>('/perf/goals', { params: { cycle_id: v.cycle_id, department_id: v.department_id, scope: 'department' } })).data;
          const keep = new Set(v.goals.map((g) => g.id).filter(Boolean));
          const saved: BeGoal[] = [];
          for (const g of v.goals) {
            const body = fromGoalDraft(g);
            if (g.id && existing.some((e) => e.id === g.id)) {
              const { aligned_to: _a, ...patch } = body;
              saved.push((await http.patch<BeGoal>(`/perf/goals/${g.id}`, patch)).data);
            } else saved.push((await http.post<BeGoal>('/perf/goals', { ...body, cycle_id: v.cycle_id, department_id: v.department_id })).data);
          }
          for (const e of existing) if (!keep.has(e.id)) await http.patch(`/perf/goals/${e.id}`, { status: 'withdrawn' });
          return saved.map(toGoal);
        },
      ),
    { success: 'Goals saved', invalidate: inv(perfKeys.goals, perfKeys.appraisals), onSuccess: () => onSuccess?.(), silentError: true },
  );

export const useGoalProgress = () =>
  useApiMutation(
    (v: { id: string; progress: number }) =>
      viaBackend(
        async () => (await http.patch<Goal>(`/perf/goals/${v.id}`, { progress: v.progress })).data,
        async () => toGoal((await http.post<BeGoal>(`/perf/goals/${v.id}/checkins`, { progress: v.progress })).data),
      ),
    { success: 'Progress updated', invalidate: inv(perfKeys.goals) },
  );

const apprInv = inv(perfKeys.appraisals, perfKeys.dashboard, perfKeys.calibration, perfKeys.feedbackRequests);

export const useAppraisalAction = <TBody = unknown>(id: string, action: 'self' | 'review' | 'feedback-requests' | 'feedback/close' | 'calibrate' | 'signoff' | 'acknowledge', success: string, onSuccess?: () => void) =>
  useApiMutation(
    (body: TBody) =>
      viaBackend(
        async () => (await http.post<Appraisal>(`/perf/appraisals/${id}/${action}`, body ?? {})).data,
        () => beAppraisalAction(id, action, (body ?? {}) as Record<string, unknown>),
      ),
    { success, invalidate: apprInv, onSuccess: () => onSuccess?.() },
  );

export const useCalibrate = (onSuccess?: () => void) =>
  useApiMutation(
    (v: { id: string; adjusted_rating: number; note: string }) =>
      viaBackend(
        async () => (await http.post<Appraisal>(`/perf/appraisals/${v.id}/calibrate`, v)).data,
        () => beAppraisalAction(v.id, 'calibrate', v),
      ),
    { success: 'Calibration recorded', invalidate: apprInv, onSuccess: () => onSuccess?.() },
  );

export const useSubmitFeedback = (onSuccess?: () => void) =>
  useApiMutation(
    (v: { appraisal_id: string; scores: Scores; comments: string; anonymous: boolean }) =>
      viaBackend(
        async () => (await http.post(`/perf/appraisals/${v.appraisal_id}/feedback`, v)).data,
        async () => (await http.post(`/perf/appraisals/${v.appraisal_id}/feedback`, { scores: fromScores(v.scores), comments: v.comments })).data,
      ),
    { success: 'Feedback submitted — thank you', invalidate: apprInv, onSuccess: () => onSuccess?.() },
  );

export interface OutcomeInput {
  type: OutcomeType;
  basis?: string;
  effective_date: string;
  notes?: string;
  proposed_designation?: string;
  proposed_grade?: string;
  /** Backend needs ids for promotions (names above are kept for display / the mock). */
  designation_id?: string;
  grade_id?: string;
  pip?: { objectives: string; support: string; review_date: string };
}

export const useCreateOutcome = (appraisalId: string, onSuccess?: () => void) =>
  useApiMutation(
    (v: OutcomeInput) =>
      viaBackend(
        async () => (await http.post<Outcome>(`/perf/appraisals/${appraisalId}/outcome`, v)).data,
        async () => {
          const body: Record<string, unknown> = { type: v.type, effective_date: v.effective_date, notes: v.notes || null, basis: v.basis || null };
          if (v.type === 'promotion') Object.assign(body, { designation_id: v.designation_id || null, grade_id: v.grade_id || null });
          if (v.type === 'pip' && v.pip)
            Object.assign(body, { objectives: v.pip.objectives.split('\n').map((s) => s.trim()).filter(Boolean), support: v.pip.support || null, review_date: v.pip.review_date });
          const { data } = await http.post<BeOutcome | { type: 'pip'; pip: BePip }>(`/perf/appraisals/${appraisalId}/outcome`, body);
          return 'pip' in data && data.type === 'pip' ? toPipOutcome(data.pip) : toOutcome(data as BeOutcome);
        },
      ),
    {
      success: (o) => (o.handoff_target === 'none' ? 'Outcome recorded' : `Outcome recorded and handed to ${o.handoff_target === 'payroll' ? 'Payroll' : 'Core HR'}`),
      invalidate: inv(perfKeys.appraisals, perfKeys.outcomes, perfKeys.dashboard),
      onSuccess: () => onSuccess?.(),
    },
  );

export const usePipOutcome = (onSuccess?: () => void) =>
  useApiMutation(
    (v: { id: string; outcome: 'improved' | 'closed' | 'escalated'; note: string }) =>
      viaBackend(
        async () => (await http.patch<Outcome>(`/perf/outcomes/${v.id}`, v)).data,
        async () => toPipOutcome((await http.post<BePip>(`/perf/pips/${v.id}/review`, { outcome: v.outcome, notes: v.note })).data),
      ),
    { success: 'PIP outcome recorded', invalidate: inv(perfKeys.outcomes), onSuccess: () => onSuccess?.() },
  );

const monthsBetween = (from: string, to?: string) => (to ? Math.max(1, Math.ceil(dayjs(to).diff(dayjs(from), 'month', true))) : null);

export const useRecommendProbation = (onSuccess?: () => void) =>
  useApiMutation(
    (v: { id: string; value: ProbationDecisionValue; comment: string; new_end?: string }) =>
      viaBackend(
        async () => (await http.post<ProbationReview>(`/perf/probation/${v.id}/recommend`, v)).data,
        async () => {
          const cur = v.value === 'extend' && v.new_end ? (await http.get<BeProbation>(`/perf/probation/${v.id}`)).data : null;
          const body = { recommendation: toBeDecision(v.value), comments: v.comment, extend_months: cur ? monthsBetween(cur.probation_end, v.new_end) : null };
          return toProbation((await http.post<BeProbation>(`/perf/probation/${v.id}/recommend`, body)).data);
        },
      ),
    { success: 'Recommendation sent to HR', invalidate: inv(perfKeys.probation, perfKeys.dashboard), onSuccess: () => onSuccess?.() },
  );

export const useDecideProbation = (onSuccess?: () => void) =>
  useApiMutation(
    (v: { id: string; decision: ProbationDecisionValue; reason: string; new_end?: string }) =>
      viaBackend(
        async () => (await http.post<ProbationReview>(`/perf/probation/${v.id}/decide`, v)).data,
        async () => {
          const { data } = await http.post<BeProbation>(`/perf/probation/${v.id}/decide`, { decision: toBeDecision(v.decision), reason: v.reason, new_end: v.new_end || null });
          const r = toProbation(data);
          // An extension schedules a new review at the new end date; report it like the mock (no final decision yet).
          return v.decision === 'extend' ? { ...r, decision: null, probation_end: data.new_end ?? r.probation_end } : r;
        },
      ),
    {
      success: (p) => (p.decision ? 'Decision recorded and handed to Core HR' : `Probation extended to ${p.probation_end}`),
      invalidate: inv(perfKeys.probation, perfKeys.dashboard),
      onSuccess: () => onSuccess?.(),
    },
  );

export const useCreateTraining = (onSuccess?: () => void) =>
  useApiMutation(
    (v: Partial<Training>) =>
      viaBackend(
        async () => (await http.post<Training>('/perf/trainings', v)).data,
        async () => toTraining((await http.post<BeTraining>('/perf/trainings', fromTraining(v))).data),
      ),
    { success: 'Training added to catalogue', invalidate: inv(perfKeys.trainings), onSuccess: () => onSuccess?.() },
  );

export const useAssignTraining = (onSuccess?: () => void) =>
  useApiMutation(
    (v: { training_id: string; employee_ids: string[]; due_date: string }) =>
      viaBackend(
        async () => (await http.post<{ created: number; skipped: number }>('/perf/training-records', v)).data,
        async () => {
          const { data } = await http.post<BeTrainingRecord[]>('/perf/training-records/assign', v);
          return { created: data.length, skipped: v.employee_ids.length - data.length };
        },
      ),
    {
      success: (d) => `Assigned to ${d.created} employee(s)${d.skipped ? ` · ${d.skipped} already had an open assignment` : ''}`,
      invalidate: inv(perfKeys.records, perfKeys.trainings, perfKeys.dashboard),
      onSuccess: () => onSuccess?.(),
    },
  );

export const useCompleteTraining = (onSuccess?: () => void) =>
  useApiMutation(
    (v: { id: string; completed_at: string; evidence_name: string; file?: File }) =>
      viaBackend(
        async () => (await http.post<TrainingRecord>(`/perf/training-records/${v.id}/complete`, { id: v.id, completed_at: v.completed_at, evidence_name: v.evidence_name })).data,
        async () => {
          const form = new FormData();
          form.append('completed_on', v.completed_at);
          if (v.file) form.append('file', v.file, v.file.name);
          const { data } = await http.post<BeTrainingRecord>(`/perf/training-records/${v.id}/complete`, form, { headers: { 'Content-Type': 'multipart/form-data' } });
          return toRecord(data);
        },
      ),
    { success: 'Completion recorded — awaiting HR verification', invalidate: inv(perfKeys.records, perfKeys.trainings, perfKeys.dashboard), onSuccess: () => onSuccess?.() },
  );

export const useVerifyTraining = (onSuccess?: () => void) =>
  useApiMutation(
    (v: { id: string; decision: 'verify' | 'reject'; reason?: string }) =>
      viaBackend(
        async () => (await http.post<TrainingRecord>(`/perf/training-records/${v.id}/verify`, v)).data,
        async () =>
          toRecord((await http.post<BeTrainingRecord>(`/perf/training-records/${v.id}/verify`, { decision: v.decision === 'verify' ? 'verified' : 'rejected', remarks: v.reason || null })).data),
      ),
    { success: (r) => (r.verified ? 'Training verified' : 'Evidence rejected'), invalidate: inv(perfKeys.records, perfKeys.trainings, perfKeys.dashboard), onSuccess: () => onSuccess?.() },
  );
