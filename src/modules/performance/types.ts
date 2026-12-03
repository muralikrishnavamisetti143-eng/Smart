/** Performance Management — entity types (Module 9). */
import type { EmployeeRef } from '@/api/lookups';

export type CycleType = 'annual' | 'half_yearly' | 'probation';
export type CycleStatus = 'draft' | 'open' | 'closed' | 'locked';

/** Strict appraisal stage order (no skipping). */
export const APPRAISAL_STAGES = ['self', 'manager', 'feedback', 'calibration', 'signoff', 'acknowledgement', 'completed'] as const;
export type AppraisalStage = (typeof APPRAISAL_STAGES)[number];

export const STAGE_LABELS: Record<AppraisalStage, string> = {
  self: 'Self-assessment',
  manager: 'Manager review',
  feedback: '360 feedback',
  calibration: 'Calibration',
  signoff: 'Sign-off',
  acknowledgement: 'Acknowledgement',
  completed: 'Completed',
};

export interface Criterion {
  id: string;
  name: string;
  weight: number;
  kind: 'competency' | 'goals';
  description?: string;
}

export interface RatingScale {
  min: number;
  max: number;
  labels: string[];
}

export interface StageDates {
  self_due: string;
  manager_due: string;
  feedback_due: string;
  calibration_due: string;
  signoff_due: string;
}

export interface Cycle {
  id: string;
  name: string;
  type: CycleType;
  period_start: string;
  period_end: string;
  rating_scale: RatingScale;
  criteria: Criterion[];
  stage_dates: StageDates;
  status: CycleStatus;
  anonymous_360: boolean;
  version: number;
  created_at: string;
  locked_at?: string | null;
  stats?: { total: number; by_stage: Partial<Record<AppraisalStage, number>> };
}

export type CycleInput = Pick<Cycle, 'name' | 'type' | 'period_start' | 'period_end' | 'rating_scale' | 'criteria' | 'stage_dates' | 'anonymous_360'> & {
  status?: CycleStatus;
};

export type GoalLevel = 'organisation' | 'department' | 'individual';

export interface Goal {
  id: string;
  cycle_id: string;
  level: GoalLevel;
  employee_id: string | null;
  department_id: string | null;
  employee?: EmployeeRef | null;
  department_name?: string | null;
  title: string;
  description?: string;
  target: string;
  weight: number;
  kpi_type: 'auto' | 'manager_rated';
  kpi_ref?: string | null;
  kpi_source_available?: boolean;
  aligned_to?: string | null;
  aligned_to_title?: string | null;
  due_date: string;
  progress: number;
  status: 'proposed' | 'agreed';
  updated_at: string;
}

export interface GoalDraft {
  id?: string;
  title: string;
  description?: string;
  target: string;
  weight: number;
  kpi_type: 'auto' | 'manager_rated';
  kpi_ref?: string | null;
  aligned_to?: string | null;
  due_date: string;
  progress?: number;
}

export interface GoalSetInput {
  cycle_id: string;
  level: GoalLevel;
  employee_id?: string | null;
  department_id?: string | null;
  goals: GoalDraft[];
}

export interface Scores {
  [criterionId: string]: number;
}

export interface FeedbackRequest {
  id: string;
  reviewer_id: string;
  reviewer?: EmployeeRef | null;
  status: 'requested' | 'submitted';
  requested_at: string;
  submitted_at?: string | null;
}

export interface RawFeedback {
  id: string;
  reviewer?: EmployeeRef | null;
  anonymous: boolean;
  scores: Scores;
  comments: string;
  submitted_at: string;
}

/** 360 read model — raw for HR/admin (audited), consolidated themes otherwise. */
export interface FeedbackView {
  mode: 'raw' | 'consolidated' | 'hidden';
  anonymous: boolean;
  requested: number;
  received: number;
  average_scores: Scores;
  themes: string[];
  raw?: RawFeedback[];
}

export interface AppraisalPermissions {
  self: boolean;
  review: boolean;
  request_feedback: boolean;
  close_feedback: boolean;
  calibrate: boolean;
  signoff: boolean;
  acknowledge: boolean;
  outcome: boolean;
  /** Reason shown next to disabled actions (server-computed). */
  reasons: Partial<Record<'self' | 'review' | 'request_feedback' | 'close_feedback' | 'calibrate' | 'signoff' | 'acknowledge' | 'outcome', string>>;
}

export interface Appraisal {
  id: string;
  cycle_id: string;
  cycle_name?: string;
  cycle_status?: CycleStatus;
  employee_id: string;
  employee?: EmployeeRef | null;
  manager_id: string | null;
  manager?: EmployeeRef | null;
  department_id: string;
  stage: AppraisalStage;
  self_assessment?: { scores: Scores; comments: string; submitted_at: string } | null;
  manager_review?: { scores: Scores; comments: string; rating: number; submitted_at: string; by_name: string } | null;
  feedback_requests: FeedbackRequest[];
  calibration?: { original_rating: number; adjusted_rating: number; note: string; by_name: string; at: string } | null;
  final_rating?: number | null;
  signoff?: { by_name: string; at: string; comment?: string } | null;
  acknowledgement?: { at: string; comment?: string } | null;
  outcome_id?: string | null;
  history: { at: string; by_name: string; action: string; note?: string }[];
  updated_at: string;
}

export interface AppraisalDetail extends Appraisal {
  cycle: Cycle;
  goals: Goal[];
  feedback: FeedbackView;
  permissions: AppraisalPermissions;
  outcome?: Outcome | null;
}

export interface MyFeedbackRequest {
  id: string;
  appraisal_id: string;
  subject: EmployeeRef | null;
  cycle_name: string;
  criteria: Criterion[];
  rating_scale: RatingScale;
  anonymous_default: boolean;
  due_date: string;
  status: 'requested' | 'submitted';
  requested_at: string;
  submitted_at?: string | null;
}

export interface CalibrationRow {
  appraisal_id: string;
  employee: EmployeeRef | null;
  department_id: string;
  department_name: string;
  grade_code?: string;
  stage: AppraisalStage;
  manager_rating: number | null;
  calibrated_rating: number | null;
  calibration_note?: string | null;
}

export interface CalibrationData {
  cycle: Cycle | null;
  rows: CalibrationRow[];
  distribution: { rating: string; label: string; count: number }[];
  by_department: { department: string; [band: string]: number | string }[];
}

export type ProbationStatus = 'upcoming' | 'due' | 'overdue' | 'recommended' | 'decided';
export type ProbationDecisionValue = 'confirm' | 'extend' | 'not_confirm';

export interface ProbationReview {
  id: string;
  employee_id: string;
  employee?: EmployeeRef | null;
  manager?: EmployeeRef | null;
  department_id: string;
  probation_start: string;
  probation_end: string;
  days_to_end: number;
  status: ProbationStatus;
  overdue: boolean;
  recommendation?: { value: ProbationDecisionValue; comment: string; by_name: string; at: string; new_end?: string | null } | null;
  decision?: { value: ProbationDecisionValue; reason: string; new_end?: string | null; by_name: string; at: string } | null;
  handoff_status?: 'pending' | 'handed_off' | null;
  extensions: number;
  history: { at: string; by_name: string; action: string; note?: string }[];
}

export type TrainingType = 'clinical_mandatory' | 'mandatory' | 'professional' | 'soft_skill';

export interface Training {
  id: string;
  code: string;
  name: string;
  type: TrainingType;
  provider: string;
  mandatory_for_roles: string[];
  validity_months: number | null;
  description?: string;
  stats?: { assigned: number; valid: number; expiring: number; overdue: number };
}

export type TrainingRecordStatus = 'assigned' | 'overdue' | 'valid' | 'expiring' | 'expired';

export interface TrainingRecord {
  id: string;
  employee_id: string;
  employee?: EmployeeRef | null;
  training_id: string;
  training_name: string;
  training_type: TrainingType;
  mandatory_clinical: boolean;
  assigned_at: string;
  due_date: string | null;
  completed_at: string | null;
  expiry_date: string | null;
  days_to_expiry: number | null;
  alert_band: 90 | 60 | 30 | null;
  status: TrainingRecordStatus;
  blocks_rostering: boolean;
  verified: boolean;
  verified_by_name?: string | null;
  evidence_name?: string | null;
}

export type OutcomeType = 'increment' | 'promotion' | 'pip' | 'none';

export interface Outcome {
  id: string;
  appraisal_id: string;
  employee?: EmployeeRef | null;
  cycle_name?: string;
  type: OutcomeType;
  final_rating: number | null;
  rating_band: string;
  basis: string;
  effective_date: string;
  notes?: string;
  proposed_designation?: string | null;
  proposed_grade?: string | null;
  pip?: { objectives: string; support: string; review_date: string; outcome?: 'improved' | 'closed' | 'escalated' | null; outcome_note?: string | null } | null;
  handoff_target: 'payroll' | 'core_hr' | 'none';
  handoff_status: 'pending' | 'handed_off' | 'failed' | 'not_applicable';
  created_by_name: string;
  created_at: string;
}

export interface PerfDashboard {
  active_cycle: Cycle | null;
  stage_counts: { stage: AppraisalStage; label: string; count: number }[];
  probation: { due: number; overdue: number };
  training: { overdue: number; expiring: number; blocks_rostering: number };
  my_actions: { label: string; link: string; count: number }[];
  pending_outcomes: number;
}

export interface PersonOption extends EmployeeRef {
  department_id: string;
  cadre?: string;
}
