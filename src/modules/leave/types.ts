/** Types for the Leave Management module (Module 6). Shared by API hooks, pages and the mock backend. */
import type { EmployeeRef } from '@/api/lookups';

export interface LeaveType {
  id: string;
  code: string;
  name: string;
  paid: boolean;
  encashable: boolean;
  half_day_allowed: boolean;
  /** Sensitive types hide the reason/medical detail from managers. */
  confidential: boolean;
  /** null = all facilities */
  facility_scope: string[] | null;
  color: string;
  status: 'active' | 'inactive';
  created_at: string;
  updated_at: string;
}

export type LeaveTypeInput = Omit<LeaveType, 'id' | 'created_at' | 'updated_at'>;

export type AccrualMethod = 'monthly' | 'annual' | 'upfront' | 'none';

export interface LeavePolicy {
  id: string;
  type_code: string;
  /** Days per calendar year. */
  entitlement: number;
  accrual: { method: AccrualMethod; rate: number; pro_rata: boolean; start_from: 'doj' | 'confirmation' };
  carry_forward_cap: number;
  encashable: boolean;
  encash_max_days: number;
  eligibility: {
    grades: string[]; // grade codes; empty = all
    employment_types: string[]; // empty = all
    genders: string[]; // empty = all
    min_tenure_days: number;
    exclude_probation: boolean;
  };
  min_notice_days: number;
  max_days_per_request: number | null;
  allow_negative: boolean;
  negative_limit: number;
  docs_required: boolean;
  docs_required_after_days: number;
  half_day_allowed: boolean;
  /** Count every calendar day (e.g. maternity) instead of excluding holidays/weekly-offs. */
  count_calendar_days: boolean;
  effective_from: string;
  version: number;
  updated_at: string;
}

export type LeavePolicyInput = Omit<LeavePolicy, 'id' | 'version' | 'updated_at'>;

export interface LeaveBalance {
  type_code: string;
  type_name: string;
  color: string;
  paid: boolean;
  half_day_allowed: boolean;
  balance: number;
  accrued: number;
  used: number;
  pending: number;
  available: number;
  carried_forward: number;
  entitlement: number;
  eligible: boolean;
  ineligible_reason?: string | null;
  allow_negative: boolean;
  negative_limit: number;
  as_of: string;
}

export type LedgerReason = 'accrual' | 'leave' | 'cancel' | 'adjust' | 'carryforward' | 'lapse' | 'encash' | 'compoff';

export interface LedgerEntry {
  id: string;
  employee_id: string;
  type_code: string;
  delta: number;
  reason: LedgerReason;
  note?: string;
  ref?: string | null;
  timestamp: string;
  actor: string;
  /** Running balance for this type after this entry (computed on list). */
  balance_after?: number;
}

export type LeaveStatus = 'pending' | 'approved' | 'rejected' | 'cancelled';

export interface LeaveRequest {
  id: string;
  employee_id: string;
  employee?: EmployeeRef | null;
  type_code: string;
  type_name?: string;
  start_date: string;
  end_date: string;
  days: number;
  half_day: boolean;
  half_day_part?: 'first' | 'second' | null;
  reason: string;
  reason_masked?: boolean;
  attachment_id?: string | null;
  attachment_name?: string | null;
  status: LeaveStatus;
  approval_id?: string | null;
  approver_id?: string | null;
  approver?: EmployeeRef | null;
  applied_by?: string | null;
  decision_comment?: string | null;
  decided_by?: string | null;
  decided_at?: string | null;
  raise_open_shifts?: boolean;
  roster_impact?: { shifts_released: string[] };
  excluded_dates?: { date: string; reason: string }[];
  created_at: string;
  updated_at: string;
}

export interface RosterImpactShiftView {
  assignment_id: string;
  roster_id: string;
  roster_status: 'draft' | 'published';
  date: string;
  shift_code: string;
  shift_name: string;
  time: string;
  coverage_after: { state: 'ok' | 'warning' | 'below_min' | 'none'; required: number; assigned: number; message?: string };
}

export interface RosterImpactView {
  shifts: RosterImpactShiftView[];
  below_min: RosterImpactShiftView[];
  warnings: RosterImpactShiftView[];
  has_roster: boolean;
}

export interface LeaveRequestDetail extends LeaveRequest {
  balance: LeaveBalance | null;
  impact: RosterImpactView;
  can_decide: boolean;
  can_cancel: boolean;
  history: { id: string; title: string; meta: string; tone?: 'green' | 'red' | 'amber' }[];
}

export interface ApplyInput {
  employee_id?: string;
  type_code: string;
  start_date: string;
  end_date: string;
  half_day: boolean;
  half_day_part?: 'first' | 'second' | null;
  reason: string;
  attachment_name?: string | null;
  /** The supporting document itself (uploaded first on the real backend; the mock only keeps the name). */
  attachment_file?: File | null;
}

export interface PreviewIssue {
  code: string;
  message: string;
}

export interface LeavePreview {
  days: number;
  calendar_days: number;
  excluded: { date: string; reason: string }[];
  balance_before: number;
  balance_after: number;
  docs_required: boolean;
  half_day_allowed: boolean;
  errors: PreviewIssue[];
  warnings: PreviewIssue[];
  impact: RosterImpactView;
}

export interface Holiday {
  id: string;
  facility_id: string;
  year: number;
  date: string;
  name: string;
  type: 'public' | 'optional';
}

export interface WeeklyOffPattern {
  id: string;
  name: string;
  facility_id: string;
  applies_to: 'all' | 'clinical' | 'non_clinical' | 'support';
  /** 0 = Sunday … 6 = Saturday */
  days: number[];
  /** Clinical staff on a published roster take weekly-offs from the roster instead. */
  shift_aware: boolean;
  status: 'active' | 'inactive';
}

export interface CompOff {
  id: string;
  employee_id: string;
  employee?: EmployeeRef | null;
  earned_on: string;
  earned_ref: string;
  days: number;
  expiry: string;
  /** pending / rejected exist on the real backend (comp-off is requested, then approved by HR). */
  status: 'earned' | 'redeemed' | 'expired' | 'pending' | 'rejected';
  granted_by: string;
  redeemed_at?: string | null;
  created_at: string;
}

export interface Encashment {
  id: string;
  employee_id: string;
  employee?: EmployeeRef | null;
  type_code: string;
  days: number;
  rate_basis: 'basic_per_day' | 'gross_per_day';
  reason: 'year_end' | 'exit' | 'request';
  status: 'pending' | 'approved' | 'rejected';
  requested_by: string;
  decided_by?: string | null;
  decision_comment?: string | null;
  created_at: string;
}

export interface TeamCalendarEntry {
  employee: EmployeeRef;
  cadre: string;
  department_id: string;
  request_id: string;
  type_code: string;
  type_name: string;
  color: string;
  status: 'approved' | 'pending';
  start_date: string;
  end_date: string;
  half_day: boolean;
}

export interface TeamCalendar {
  from: string;
  to: string;
  entries: TeamCalendarEntry[];
  concurrency: { date: string; department_id: string; department: string; cadre: string; count: number; limit: number }[];
  holidays: { date: string; name: string; type: 'public' | 'optional' }[];
}
