/**
 * Performance — FastAPI record shapes and mappers to the frontend types (used only when VITE_USE_MOCK_API=false).
 * Backend: app/modules/performance/* (cycles, goals, appraisals, outcomes/pips, probation, training, views).
 */
import { dayjs } from '@/lib/utils';
import type { EmployeeRef } from '@/api/lookups';
import type {
  Appraisal,
  AppraisalPermissions,
  AppraisalStage,
  CalibrationData,
  Criterion,
  Cycle,
  CycleInput,
  FeedbackView,
  Goal,
  GoalDraft,
  MyFeedbackRequest,
  Outcome,
  PerfDashboard,
  PersonOption,
  ProbationDecisionValue,
  ProbationReview,
  Scores,
  Training,
  TrainingRecord,
  TrainingType,
} from './types';
import { STAGE_LABELS } from './types';

type Num = number | string | null | undefined;
const num = (v: Num): number | null => (v === null || v === undefined || v === '' ? null : Number(v));
const num0 = (v: Num) => num(v) ?? 0;

/* ---------------- stages ---------------- */
const TO_UI: Record<string, AppraisalStage> = { self_assessment: 'self', manager_review: 'manager' };
const TO_BE: Record<string, string> = { self: 'self_assessment', manager: 'manager_review' };
export const uiStage = (s: string): AppraisalStage => TO_UI[s] ?? (s as AppraisalStage);
export const beStage = (s: string) => TO_BE[s] ?? s;

/* ---------------- refs ---------------- */
export interface BeRef extends EmployeeRef {
  department_id?: string | null;
  cadre?: string | null;
}
const ref = (r?: BeRef | null): EmployeeRef | null =>
  r ? { id: r.id, employee_code: r.employee_code ?? '', name: r.name, department: r.department ?? undefined, designation: r.designation ?? undefined, photo_url: null } : null;
export const toPerson = (r: BeRef): PersonOption => ({ ...ref(r)!, department_id: r.department_id ?? '', cadre: r.cadre ?? undefined });

/* ---------------- cycles ---------------- */
interface BeWindow {
  start: string;
  end: string;
}
export interface BeCycle {
  id: string;
  name: string;
  type: Cycle['type'];
  period: BeWindow;
  rating_scale: { min: number; max: number; labels: { value: number; label: string }[] };
  criteria: { code: string; name: string; weight: Num; kind?: 'competency' | 'goals'; description?: string | null }[];
  phases?: Partial<Record<'goal_setting' | 'self_assessment' | 'manager_review' | 'feedback' | 'calibration' | 'signoff', BeWindow | null>>;
  feedback?: { enabled?: boolean; anonymous_default?: boolean };
  status: Cycle['status'];
  version?: number;
  created_at?: string;
  locked_at?: string | null;
  stats?: { total: number; by_stage: Partial<Record<AppraisalStage, number>> } | null;
}

export const toCriterion = (c: BeCycle['criteria'][number]): Criterion => ({ id: c.code, name: c.name, weight: num0(c.weight), kind: c.kind ?? 'competency', description: c.description ?? undefined });

export function toScale(s: BeCycle['rating_scale']): Cycle['rating_scale'] {
  const labels: string[] = [];
  for (let v = s.min; v <= s.max; v++) labels.push(s.labels?.find((l) => l.value === v)?.label ?? String(v));
  return { min: s.min, max: s.max, labels };
}

export function toCycle(c: BeCycle): Cycle {
  const ph = c.phases ?? {};
  const end = (k: keyof NonNullable<BeCycle['phases']>) => ph[k]?.end ?? '';
  return {
    id: c.id,
    name: c.name,
    type: c.type,
    period_start: c.period?.start,
    period_end: c.period?.end,
    rating_scale: toScale(c.rating_scale),
    criteria: (c.criteria ?? []).map(toCriterion),
    stage_dates: { self_due: end('self_assessment'), manager_due: end('manager_review'), feedback_due: end('feedback'), calibration_due: end('calibration'), signoff_due: end('signoff') },
    status: c.status,
    anonymous_360: c.feedback?.anonymous_default ?? true,
    version: c.version ?? 1,
    created_at: c.created_at ?? '',
    locked_at: c.locked_at ?? null,
    stats: c.stats ?? undefined,
  };
}

/** Frontend cycle form → backend CycleIn / CyclePatch. */
export function fromCycleInput(d: Partial<CycleInput>, isCreate: boolean) {
  const out: Record<string, unknown> = {};
  if (d.name !== undefined) out.name = d.name;
  if (isCreate && d.type) out.type = d.type;
  if (d.period_start && d.period_end) out.period = { start: d.period_start, end: d.period_end };
  if (d.rating_scale) out.rating_scale = { min: d.rating_scale.min, max: d.rating_scale.max, labels: d.rating_scale.labels.map((label, i) => ({ value: d.rating_scale!.min + i, label })) };
  if (d.criteria) out.criteria = d.criteria.map((c) => ({ code: c.id, name: c.name, weight: c.weight, kind: c.kind, description: c.description ?? null }));
  if (d.stage_dates) {
    const sd = d.stage_dates;
    const seq: [string, string][] = [
      ['self_assessment', sd.self_due],
      ['manager_review', sd.manager_due],
      ['feedback', sd.feedback_due],
      ['calibration', sd.calibration_due],
      ['signoff', sd.signoff_due],
    ];
    const phases: Record<string, BeWindow> = {};
    let prev = d.period_start ?? seq.find(([, v]) => v)?.[1] ?? '';
    seq.forEach(([k, v]) => {
      if (!v) return;
      phases[k] = { start: prev && prev <= v ? prev : v, end: v };
      prev = v;
    });
    out.phases = phases;
  }
  if (d.anonymous_360 !== undefined) out.feedback = { enabled: true, anonymous_default: d.anonymous_360 };
  return out;
}

/* ---------------- goals ---------------- */
export interface BeGoal {
  id: string;
  cycle_id: string;
  scope: 'individual' | 'department';
  employee_id: string | null;
  department_id: string | null;
  title: string;
  description?: string | null;
  target?: string | null;
  weight: Num;
  kpi?: { source: string; target_value?: Num; missing?: boolean; actual?: Num };
  due_date?: string | null;
  aligned_to?: string | null;
  progress?: Num;
  status: string;
  updated_at?: string;
  created_at?: string;
  employee?: BeRef | null;
  department_name?: string | null;
  aligned_to_title?: string | null;
}

const KPI_TO_BE: Record<string, string> = { 'attendance.punctuality': 'attendance_pct', 'training.compliance': 'training_completion' };
const KPI_TO_UI: Record<string, string> = { attendance_pct: 'attendance.punctuality', training_completion: 'training.compliance' };

export const toGoal = (g: BeGoal): Goal => {
  const auto = !!g.kpi && g.kpi.source !== 'manual';
  return {
    id: g.id,
    cycle_id: g.cycle_id,
    level: g.scope === 'department' ? 'department' : 'individual',
    employee_id: g.employee_id,
    department_id: g.department_id,
    employee: ref(g.employee),
    department_name: g.department_name ?? null,
    title: g.title,
    description: g.description ?? undefined,
    target: g.target ?? '',
    weight: num0(g.weight),
    kpi_type: auto ? 'auto' : 'manager_rated',
    kpi_ref: auto ? KPI_TO_UI[g.kpi!.source] ?? g.kpi!.source : null,
    kpi_source_available: auto ? !g.kpi!.missing : true,
    aligned_to: g.aligned_to ?? null,
    aligned_to_title: g.aligned_to_title ?? null,
    due_date: g.due_date ?? '',
    progress: Math.round(num0(g.progress)),
    status: g.status === 'agreed' ? 'agreed' : 'proposed',
    updated_at: g.updated_at ?? g.created_at ?? '',
  };
};

/** Goal draft → backend GoalIn (KPI sources the backend can't read fall back to manager rating). */
export function fromGoalDraft(g: GoalDraft) {
  const source = g.kpi_type === 'auto' && g.kpi_ref ? KPI_TO_BE[g.kpi_ref] : undefined;
  const target = Number(String(g.target ?? '').match(/\d+(\.\d+)?/)?.[0] ?? '100');
  return {
    title: g.title,
    description: g.description || null,
    target: g.target,
    weight: g.weight,
    kpi: source ? { source, target_value: target || 100, unit: '%' } : { source: 'manual' },
    due_date: g.due_date || null,
    aligned_to: g.aligned_to || null,
  };
}

/* ---------------- appraisals ---------------- */
interface BeScore {
  code: string;
  score: Num;
}
interface BeHist {
  at: string;
  action: string;
  by_name?: string;
  stage?: string;
  from?: string;
}
export interface BeAppraisal {
  id: string;
  cycle_id: string;
  employee_id: string;
  manager_id: string | null;
  department_id: string;
  stage: string;
  self_assessment?: { criteria_scores: BeScore[]; comments?: string | null; submitted_at: string } | null;
  manager_review?: { criteria_scores: BeScore[]; goal_scores?: { goal_id: string; score: Num }[]; comments?: string | null; submitted_at: string; by_name?: string } | null;
  computed_score?: Num;
  feedback_requests?: { reviewer_id: string; status: 'requested' | 'submitted'; requested_at: string; submitted_at?: string | null; reviewer?: BeRef | null }[];
  calibration?: { original_rating: Num; adjusted_rating: Num; reason?: string | null; by_name?: string; at: string } | null;
  final_rating?: Num;
  effective_rating?: Num;
  signoff?: { by_name?: string; at: string; comment?: string | null } | null;
  acknowledgement?: { at: string; comment?: string | null } | null;
  outcome_id?: string | null;
  history?: BeHist[];
  updated_at?: string;
  created_at?: string;
  cycle_name?: string;
  cycle_status?: Cycle['status'];
  employee?: BeRef | null;
  manager?: BeRef | null;
  permissions?: AppraisalPermissions;
}

export const toScores = (list?: BeScore[] | null): Scores => Object.fromEntries((list ?? []).map((s) => [s.code, num0(s.score)]));
export const fromScores = (s: Scores) => Object.entries(s ?? {}).map(([code, score]) => ({ code, score }));

const ACTION_LABEL: Record<string, string> = {
  created: 'Appraisal created — self-assessment due',
  'self_assessment.submitted': 'Self-assessment submitted',
  'manager_review.submitted': 'Manager review submitted',
  'feedback.closed': '360 feedback closed',
  'calibration.done': 'Calibrated',
  signed_off: 'Signed off',
  acknowledged: 'Acknowledged by employee',
  manager_handover: 'Reviewer changed (manager handover)',
};

export function toAppraisal(a: BeAppraisal): Appraisal {
  return {
    id: a.id,
    cycle_id: a.cycle_id,
    cycle_name: a.cycle_name,
    cycle_status: a.cycle_status,
    employee_id: a.employee_id,
    employee: ref(a.employee),
    manager_id: a.manager_id,
    manager: ref(a.manager),
    department_id: a.department_id,
    stage: uiStage(a.stage),
    self_assessment: a.self_assessment ? { scores: toScores(a.self_assessment.criteria_scores), comments: a.self_assessment.comments ?? '', submitted_at: a.self_assessment.submitted_at } : null,
    manager_review: a.manager_review
      ? { scores: toScores(a.manager_review.criteria_scores), comments: a.manager_review.comments ?? '', rating: num0(a.computed_score), submitted_at: a.manager_review.submitted_at, by_name: a.manager_review.by_name ?? '' }
      : null,
    feedback_requests: (a.feedback_requests ?? []).map((r) => ({ id: r.reviewer_id, reviewer_id: r.reviewer_id, reviewer: ref(r.reviewer), status: r.status, requested_at: r.requested_at, submitted_at: r.submitted_at ?? null })),
    calibration: a.calibration
      ? { original_rating: num0(a.calibration.original_rating), adjusted_rating: num0(a.calibration.adjusted_rating), note: a.calibration.reason ?? '', by_name: a.calibration.by_name ?? '', at: a.calibration.at }
      : null,
    final_rating: num(a.effective_rating ?? a.final_rating),
    signoff: a.signoff ? { by_name: a.signoff.by_name ?? '', at: a.signoff.at, comment: a.signoff.comment ?? undefined } : null,
    acknowledgement: a.acknowledgement ? { at: a.acknowledgement.at, comment: a.acknowledgement.comment ?? undefined } : null,
    outcome_id: a.outcome_id ?? null,
    history: [...(a.history ?? [])].reverse().map((h) => ({ at: h.at, by_name: h.by_name ?? 'System', action: ACTION_LABEL[h.action] ?? h.action })),
    updated_at: a.updated_at ?? a.created_at ?? '',
  };
}

export interface BeFeedbackList {
  mode: 'raw' | 'consolidated';
  items?: { id: string; reviewer_id: string | null; reviewer?: BeRef | null; anonymous: boolean; scores: BeScore[]; comments?: string | null; submitted_at: string }[];
  summary: { responses: number; averages: Record<string, Num>; comments: string[] };
}

export function toFeedbackView(fb: BeFeedbackList | null, requested: number, anonymous: boolean): FeedbackView {
  if (!fb) return { mode: 'hidden', anonymous, requested, received: 0, average_scores: {}, themes: [] };
  return {
    mode: fb.mode,
    anonymous: anonymous || (fb.items ?? []).some((f) => f.anonymous),
    requested,
    received: fb.summary.responses,
    average_scores: Object.fromEntries(Object.entries(fb.summary.averages ?? {}).map(([k, v]) => [k, num0(v)])),
    themes: fb.summary.comments ?? [],
    raw: fb.items?.map((f) => ({ id: f.id, reviewer: f.anonymous ? null : ref(f.reviewer), anonymous: f.anonymous, scores: toScores(f.scores), comments: f.comments ?? '', submitted_at: f.submitted_at })),
  };
}

export interface BeFeedbackRequest {
  id: string;
  appraisal_id: string;
  subject: BeRef | null;
  cycle_name: string;
  cycle_status?: Cycle['status'];
  criteria: BeCycle['criteria'];
  rating_scale: BeCycle['rating_scale'];
  anonymous_default: boolean;
  due_date: string | null;
  status: 'requested' | 'submitted';
  requested_at: string;
  submitted_at?: string | null;
}
export const toFeedbackRequest = (r: BeFeedbackRequest): MyFeedbackRequest & { cycle_status?: string } => ({
  id: r.id,
  appraisal_id: r.appraisal_id,
  subject: ref(r.subject),
  cycle_name: r.cycle_name,
  criteria: (r.criteria ?? []).map(toCriterion),
  rating_scale: toScale(r.rating_scale),
  anonymous_default: r.anonymous_default,
  due_date: r.due_date ?? '',
  status: r.status,
  requested_at: r.requested_at,
  submitted_at: r.submitted_at ?? null,
  cycle_status: r.cycle_status,
});

/* ---------------- calibration / dashboard ---------------- */
export interface BeCalibration {
  cycle: BeCycle | null;
  rows: { appraisal_id: string; employee: BeRef | null; department_id: string; department_name: string; grade_code?: string | null; stage: string; manager_rating: Num; calibrated_rating: Num; calibration_note?: string | null }[];
  distribution: CalibrationData['distribution'];
  by_department: CalibrationData['by_department'];
}
export const toCalibration = (c: BeCalibration): CalibrationData => ({
  cycle: c.cycle ? toCycle(c.cycle) : null,
  rows: c.rows.map((r) => ({
    appraisal_id: r.appraisal_id,
    employee: ref(r.employee),
    department_id: r.department_id,
    department_name: r.department_name,
    grade_code: r.grade_code ?? undefined,
    stage: uiStage(r.stage),
    manager_rating: num(r.manager_rating),
    calibrated_rating: num(r.calibrated_rating),
    calibration_note: r.calibration_note ?? null,
  })),
  distribution: c.distribution,
  by_department: c.by_department,
});

export interface BeDashboard {
  active_cycle: BeCycle | null;
  stage_counts: { stage: string; count: number }[];
  probation: PerfDashboard['probation'];
  training: PerfDashboard['training'];
  my_actions: PerfDashboard['my_actions'];
  pending_outcomes: number;
}
export function toDashboard(d: BeDashboard): PerfDashboard {
  const counts = new Map(d.stage_counts.map((s) => [uiStage(s.stage), s.count]));
  return {
    active_cycle: d.active_cycle ? toCycle(d.active_cycle) : null,
    stage_counts: (Object.keys(STAGE_LABELS) as AppraisalStage[]).map((s) => ({ stage: s, label: STAGE_LABELS[s], count: counts.get(s) ?? 0 })),
    probation: d.probation,
    training: d.training,
    my_actions: d.my_actions,
    pending_outcomes: d.pending_outcomes,
  };
}

/* ---------------- outcomes / PIPs ---------------- */
export interface BeOutcome {
  id: string;
  type: 'increment' | 'promotion' | 'none';
  appraisal_id: string;
  employee?: BeRef | null;
  cycle_name?: string | null;
  rating?: Num;
  rating_label?: string | null;
  increment_pct?: Num;
  basis_text?: string | null;
  effective_date: string;
  notes?: string | null;
  designation_name?: string | null;
  grade_code?: string | null;
  handoff_status: string;
  created_by_name?: string;
  created_at: string;
}
export interface BePip {
  id: string;
  appraisal_id?: string | null;
  employee?: BeRef | null;
  cycle_name?: string | null;
  rating?: Num;
  rating_label?: string | null;
  objectives: string[];
  support?: string | null;
  review_date: string;
  status: string;
  reviews?: { outcome: string; notes: string; at: string }[];
  created_by_name?: string;
  created_at: string;
}

const HANDOFF: Record<string, Outcome['handoff_status']> = { published: 'handed_off', applied: 'handed_off', scheduled: 'handed_off', recommended: 'pending', not_applicable: 'not_applicable', failed: 'failed' };

export const toOutcome = (o: BeOutcome): Outcome => ({
  id: o.id,
  appraisal_id: o.appraisal_id,
  employee: ref(o.employee),
  cycle_name: o.cycle_name ?? undefined,
  type: o.type,
  final_rating: num(o.rating),
  rating_band: o.rating_label ?? '—',
  basis: o.basis_text || (o.type === 'increment' ? `Increment ${money2(o.increment_pct)}% per rating band` : o.type === 'promotion' ? 'Promotion recommendation' : 'No change'),
  effective_date: o.effective_date,
  notes: o.notes ?? undefined,
  proposed_designation: o.designation_name ?? null,
  proposed_grade: o.grade_code ?? null,
  pip: null,
  handoff_target: o.type === 'increment' ? 'payroll' : o.type === 'promotion' ? 'core_hr' : 'none',
  handoff_status: HANDOFF[o.handoff_status] ?? 'pending',
  created_by_name: o.created_by_name ?? '',
  created_at: o.created_at,
});
const money2 = (v: Num) => (v === null || v === undefined ? '0' : String(v));

export const toPipOutcome = (p: BePip): Outcome => {
  const last = p.reviews?.length ? p.reviews[p.reviews.length - 1] : undefined;
  const done = ['improved', 'closed', 'escalated'].includes(p.status) ? (p.status as 'improved' | 'closed' | 'escalated') : null;
  return {
    id: p.id,
    appraisal_id: p.appraisal_id ?? '',
    employee: ref(p.employee),
    cycle_name: p.cycle_name ?? undefined,
    type: 'pip',
    final_rating: num(p.rating),
    rating_band: p.rating_label ?? '—',
    basis: 'Performance improvement plan',
    effective_date: (p.created_at ?? '').slice(0, 10),
    pip: { objectives: (p.objectives ?? []).join('\n'), support: p.support ?? '', review_date: p.review_date, outcome: done, outcome_note: done ? last?.notes ?? null : null },
    handoff_target: 'none',
    handoff_status: 'not_applicable',
    created_by_name: p.created_by_name ?? '',
    created_at: p.created_at,
  };
};

/* ---------------- probation ---------------- */
export interface BeProbation {
  id: string;
  employee_id: string;
  department_id: string;
  probation_start?: string | null;
  probation_end: string;
  status: 'pending' | 'recommended' | 'confirmed' | 'extended' | 'not_confirmed';
  overdue?: boolean;
  recommendation?: { recommendation: 'confirm' | 'extend' | 'terminate'; comments: string; extend_months?: number | null; by_name?: string; at: string } | null;
  decision?: 'confirm' | 'extend' | 'terminate' | null;
  decision_reason?: string | null;
  decided_at?: string | null;
  decided_by_name?: string | null;
  new_end?: string | null;
  extensions?: unknown[];
  employee?: BeRef | null;
  manager?: BeRef | null;
  created_at?: string;
}
const decVal = (v: string): ProbationDecisionValue => (v === 'terminate' ? 'not_confirm' : (v as ProbationDecisionValue));
export const toBeDecision = (v: ProbationDecisionValue) => (v === 'not_confirm' ? 'terminate' : v);

export function toProbation(p: BeProbation): ProbationReview {
  const days = dayjs(p.probation_end).startOf('day').diff(dayjs().startOf('day'), 'day');
  const decided = !!p.decision || ['confirmed', 'extended', 'not_confirmed'].includes(p.status);
  const status: ProbationReview['status'] = decided ? 'decided' : days < 0 ? 'overdue' : p.status === 'recommended' ? 'recommended' : days <= 30 ? 'due' : 'upcoming';
  const rec = p.recommendation;
  const history: ProbationReview['history'] = [];
  if (p.created_at) history.push({ at: p.created_at, by_name: 'System', action: 'Confirmation review created' });
  if (rec) history.unshift({ at: rec.at, by_name: rec.by_name ?? '', action: `Recommended: ${decVal(rec.recommendation).replace('_', ' ')}`, note: rec.comments });
  if (p.decision && p.decided_at) history.unshift({ at: p.decided_at, by_name: p.decided_by_name ?? '', action: `Decision: ${decVal(p.decision).replace('_', ' ')} — applied in Core HR`, note: p.decision_reason ?? undefined });
  return {
    id: p.id,
    employee_id: p.employee_id,
    employee: ref(p.employee),
    manager: ref(p.manager),
    department_id: p.department_id,
    probation_start: p.probation_start ?? '',
    probation_end: p.probation_end,
    days_to_end: days,
    status,
    overdue: !decided && days < 0,
    recommendation: rec
      ? { value: decVal(rec.recommendation), comment: rec.comments, by_name: rec.by_name ?? '', at: rec.at, new_end: rec.extend_months ? dayjs(p.probation_end).add(rec.extend_months, 'month').format('YYYY-MM-DD') : null }
      : null,
    decision: p.decision ? { value: decVal(p.decision), reason: p.decision_reason ?? '', new_end: p.new_end ?? null, by_name: p.decided_by_name ?? '', at: p.decided_at ?? '' } : null,
    handoff_status: decided ? 'handed_off' : null,
    extensions: p.extensions?.length ?? 0,
    history,
  };
}

/* ---------------- training ---------------- */
export interface BeTraining {
  id: string;
  code: string;
  name: string;
  type: string;
  mandatory?: boolean;
  blocking?: boolean;
  is_certification?: boolean;
  provider?: string | null;
  mandatory_for_roles?: string[];
  validity_months?: number | null;
  description?: string | null;
  stats?: Training['stats'];
}
const UI_TYPES = new Set(['clinical_mandatory', 'mandatory', 'professional', 'soft_skill']);
const trainingType = (type?: string | null, blocking?: boolean, mandatory?: boolean): TrainingType =>
  type && UI_TYPES.has(type) ? (type as TrainingType) : blocking ? 'clinical_mandatory' : mandatory ? 'mandatory' : 'professional';

export const toTraining = (t: BeTraining): Training => ({
  id: t.id,
  code: t.code,
  name: t.name,
  type: trainingType(t.type, t.blocking, t.mandatory),
  provider: t.provider ?? '',
  mandatory_for_roles: t.mandatory_for_roles ?? [],
  validity_months: t.validity_months ?? null,
  description: t.description ?? undefined,
  stats: t.stats,
});

export const fromTraining = (v: Partial<Training>) => ({
  code: v.code,
  name: v.name,
  type: v.type ?? 'professional',
  mandatory: v.type === 'clinical_mandatory' || v.type === 'mandatory',
  blocking: v.type === 'clinical_mandatory',
  is_certification: !!v.validity_months,
  validity_months: v.validity_months || null,
  mandatory_for_roles: v.mandatory_for_roles ?? [],
  provider: v.provider || null,
  description: v.description || null,
});

export interface BeTrainingRecord {
  id: string;
  employee_id: string;
  employee?: BeRef | null;
  training_id: string;
  name: string;
  training_type?: string | null;
  mandatory?: boolean;
  blocking?: boolean;
  status: string;
  ui_status?: TrainingRecord['status'];
  created_at: string;
  due_date: string | null;
  completed_at: string | null;
  expiry_date: string | null;
  verification_status?: 'pending' | 'verified' | 'rejected' | null;
  verified_by_name?: string | null;
  evidence_name?: string | null;
}

export function toRecord(r: BeTrainingRecord): TrainingRecord {
  const today = dayjs().startOf('day');
  let days: number | null = null;
  let band: TrainingRecord['alert_band'] = null;
  let status: TrainingRecord['status'];
  if (r.completed_at) {
    if (!r.expiry_date) status = 'valid';
    else {
      days = dayjs(r.expiry_date).startOf('day').diff(today, 'day');
      if (days < 0) status = 'expired';
      else if (days <= 90) {
        status = 'expiring';
        band = days <= 30 ? 30 : days <= 60 ? 60 : 90;
      } else status = 'valid';
    }
  } else status = r.status === 'overdue' || (r.due_date && r.due_date < today.format('YYYY-MM-DD')) ? 'overdue' : 'assigned';
  const type = trainingType(r.training_type, r.blocking, r.mandatory);
  const lapsed = status === 'expired' || status === 'overdue';
  return {
    id: r.id,
    employee_id: r.employee_id,
    employee: ref(r.employee),
    training_id: r.training_id,
    training_name: r.name,
    training_type: type,
    mandatory_clinical: !!r.blocking,
    assigned_at: r.created_at,
    due_date: r.due_date,
    completed_at: r.completed_at,
    expiry_date: r.expiry_date,
    days_to_expiry: days,
    alert_band: band,
    status,
    blocks_rostering: !!r.blocking && lapsed,
    verified: r.verification_status === 'verified',
    verified_by_name: r.verified_by_name ?? null,
    evidence_name: r.evidence_name ?? null,
  };
}
