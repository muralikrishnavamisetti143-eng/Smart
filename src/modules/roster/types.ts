/** Types for the Flexible Shift & Roster module (Module 5). Shared by API hooks, pages and the mock backend. */
import type { EmployeeRef } from '@/api/lookups';

export type ShiftType = 'morning' | 'evening' | 'night' | 'general' | 'split' | '12h' | 'on_call' | 'half_day';

export const SHIFT_TYPES: { value: ShiftType; label: string }[] = [
  { value: 'morning', label: 'Morning' },
  { value: 'evening', label: 'Evening' },
  { value: 'night', label: 'Night' },
  { value: 'general', label: 'General' },
  { value: 'split', label: 'Split' },
  { value: '12h', label: '12-hour' },
  { value: 'on_call', label: 'On-call / standby' },
  { value: 'half_day', label: 'Half-day' },
];

export interface ShiftBreak {
  label: string;
  minutes: number;
  paid: boolean;
}

export type DifferentialKind = 'night' | 'weekend' | 'shift' | 'on_call';

export interface ShiftDifferential {
  kind: DifferentialKind;
  /** Payroll component code the allowance maps to (no pay rate is set here). */
  component_code: string;
}

export interface Shift {
  id: string;
  code: string;
  name: string;
  type: ShiftType;
  start: string; // HH:mm
  end: string; // HH:mm
  /** Second block for split shifts. */
  second_start?: string | null;
  second_end?: string | null;
  crosses_midnight: boolean;
  grace_minutes: number;
  breaks: ShiftBreak[];
  night_window?: { start: string; end: string } | null;
  ot_threshold_minutes: number;
  differential: boolean;
  differentials: ShiftDifferential[];
  facility_id: string | null;
  effective_from: string;
  status: 'active' | 'inactive';
  version: number;
  /** Net working hours (computed server-side). */
  hours: number;
  created_at: string;
  updated_at: string;
}

export type ShiftInput = Omit<Shift, 'id' | 'version' | 'hours' | 'created_at' | 'updated_at' | 'status'> & { status?: Shift['status'] };

export interface SkillRequirement {
  label: string;
  designation_ids?: string[];
  cadre?: string;
  count: number;
}

export type DayType = 'all' | 'weekday' | 'weekend' | 'holiday';

export interface CoverageRule {
  id: string;
  department_id: string;
  shift_code: string;
  day_type: DayType;
  min_headcount: number;
  skill_mix: SkillRequirement[];
  /** e.g. "1:2" nurses : beds. */
  nurse_bed_ratio?: string | null;
  beds?: number | null;
  effective_from: string;
  created_at: string;
  updated_at: string;
}

export type CoverageRuleInput = Omit<CoverageRule, 'id' | 'created_at' | 'updated_at'>;

export interface FatigueRules {
  id: string;
  min_rest_hours: number;
  max_consecutive_nights: number;
  weekly_hour_cap: number;
  /** Legal maximum — never overridable. */
  legal_weekly_hour_cap: number;
  max_consecutive_days: number;
  overridable: { rest: boolean; consecutive_nights: boolean; hour_cap: boolean; coverage: boolean };
  updated_at: string;
  updated_by?: string | null;
}

export interface RotationPattern {
  id: string;
  name: string;
  /** Shift code per step, or "OFF". */
  sequence: string[];
  cycle_length: number;
  department_scope: string[];
  description?: string;
  created_at: string;
}

export type RosterStatus = 'draft' | 'published';

export interface Roster {
  id: string;
  department_id: string;
  department_name?: string;
  facility_id: string;
  period_type: 'week' | 'month';
  start_date: string;
  end_date: string;
  status: RosterStatus;
  version: number;
  published_at?: string | null;
  published_by?: string | null;
  override_reason?: string | null;
  created_at: string;
  updated_at: string;
  /** List extras */
  assignment_count?: number;
  below_min_count?: number;
  staff_count?: number;
}

export type AssignmentSource = 'manual' | 'auto' | 'swap' | 'open_shift';

export interface Assignment {
  id: string;
  roster_id: string;
  employee_id: string;
  date: string;
  shift_code: string;
  status: 'scheduled' | 'released';
  source: AssignmentSource;
  oncall: boolean;
  override_reason?: string | null;
  released_reason?: string | null;
  leave_request_id?: string | null;
  created_at: string;
}

export type CoverageState = 'ok' | 'warning' | 'below_min' | 'none';

export interface CoverageCell {
  date: string;
  shift_code: string;
  required: number;
  assigned: number;
  state: CoverageState;
  missing_skills: string[];
  ratio_required?: number | null;
  message?: string;
}

export type RuleCode =
  | 'COVERAGE_BELOW_MIN'
  | 'REST_VIOLATION'
  | 'CONSECUTIVE_NIGHTS_EXCEEDED'
  | 'HOUR_CAP_EXCEEDED'
  | 'DOUBLE_BOOKED'
  | 'BLOCKED'
  | 'ON_LEAVE'
  | 'CONSECUTIVE_DAYS_EXCEEDED';

export interface RuleIssue {
  code: RuleCode;
  message: string;
  severity: 'blocker' | 'warning';
  overridable: boolean;
  date?: string;
  shift_code?: string;
  employee_id?: string;
  employee_name?: string;
  overridden?: boolean;
}

export interface RosterStaff {
  employee: EmployeeRef;
  designation_id: string;
  cadre: string;
  status: string;
  blocked: boolean;
  blocked_reason?: string | null;
  /** Dates (YYYY-MM-DD) the employee is on approved leave. */
  leave_dates: string[];
  stats: { shifts: number; nights: number; weekends: number; hours: number };
}

export interface RosterDetail {
  roster: Roster;
  dates: string[];
  staff: RosterStaff[];
  assignments: Assignment[];
  shifts: Shift[];
  coverage: CoverageCell[];
  issues: RuleIssue[];
  holidays: { date: string; name: string }[];
  can_edit: boolean;
  can_publish: boolean;
  can_override: boolean;
  changes: { id: string; at: string; actor: string; summary: string }[];
}

export interface AssignInput {
  employee_id: string;
  date: string;
  shift_code: string;
  oncall?: boolean;
  /** Replace any existing assignment on that date (cell edit). */
  replace?: boolean;
  override_reason?: string;
  /** Required once the roster is published (tracked change). */
  acknowledge_published?: boolean;
}

export interface AssignResult {
  assignment: Assignment;
  warnings: RuleIssue[];
}

export interface GenerateProposal {
  id: string;
  roster_id: string;
  mode: 'rotation' | 'auto';
  status: 'completed' | 'committed' | 'discarded';
  base_version: number;
  proposed: { employee_id: string; date: string; shift_code: string }[];
  diff: {
    added: { employee_id: string; employee_name: string; date: string; shift_code: string }[];
    removed: { employee_id: string; employee_name: string; date: string; shift_code: string }[];
    changed: { employee_id: string; employee_name: string; date: string; from: string; to: string }[];
  };
  unmet: { date: string; shift_code: string; message: string }[];
  explanations: string[];
  created_at: string;
}

export interface ValidationResult {
  blockers: RuleIssue[];
  warnings: RuleIssue[];
  can_override: boolean;
  has_hard_blockers: boolean;
}

export type SwapStatus = 'requested' | 'accepted' | 'approved' | 'rejected' | 'declined' | 'cancelled';

export interface SwapRequest {
  id: string;
  from_emp: string;
  to_emp: string;
  from_employee?: EmployeeRef | null;
  to_employee?: EmployeeRef | null;
  from_assignment_id: string;
  to_assignment_id: string;
  from_date: string;
  from_shift: string;
  to_date: string;
  to_shift: string;
  department_id: string;
  reason?: string;
  status: SwapStatus;
  approval_id?: string | null;
  decision_comment?: string | null;
  history: { at: string; actor: string; action: string; note?: string }[];
  created_at: string;
}

export type OpenShiftStatus = 'open' | 'filled' | 'escalated' | 'cancelled';

export interface OpenShift {
  id: string;
  roster_id: string;
  department_id: string;
  department_name?: string;
  date: string;
  shift_code: string;
  eligibility: { cadre?: string | null; designation_ids?: string[] };
  note?: string;
  status: OpenShiftStatus;
  volunteers: { employee_id: string; employee?: EmployeeRef | null; at: string; eligible?: boolean; issues?: string[] }[];
  filled_by?: string | null;
  filled_employee?: EmployeeRef | null;
  created_by: string;
  created_at: string;
  /** For the current user (self-service list). */
  i_volunteered?: boolean;
}

export interface OnCallSchedule {
  id: string;
  department_id: string;
  department_name?: string;
  employee_id: string;
  employee?: EmployeeRef | null;
  start: string; // ISO datetime
  end: string;
  status: 'scheduled' | 'called_in' | 'completed' | 'cancelled';
  note?: string;
  created_at: string;
}

export interface MyShift {
  id: string;
  date: string;
  shift_code: string;
  shift: Pick<Shift, 'code' | 'name' | 'type' | 'start' | 'end' | 'second_start' | 'second_end' | 'crosses_midnight' | 'hours'> | null;
  department_id: string;
  department_name?: string;
  roster_id: string;
  source: AssignmentSource;
  oncall: boolean;
  status: Assignment['status'];
}
