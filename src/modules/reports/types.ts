export type DashboardId = 'leadership' | 'hr' | 'payroll' | 'department' | 'employee';
export type Period = 'this_month' | 'last_month' | 'last_3_months' | 'last_6_months' | 'last_12_months';

export interface DashboardFilters {
  period: Period;
  facility?: string;
  department?: string;
}

export interface WidgetDef {
  id: string;
  type: 'kpi' | 'chart' | 'table' | 'alert' | 'card';
  title: string;
  mandatory?: boolean;
}

export interface DashboardDef {
  id: DashboardId;
  name: string;
  description: string;
  widgets: WidgetDef[];
  /** Personalisation saved by the user. */
  hidden: string[];
  default_period: Period;
  /** Department heads are pinned to their department. */
  locked_department?: string | null;
  scope_label: string;
}

export interface DashboardSummary {
  id: DashboardId;
  name: string;
}

export interface WidgetEnvelope<T> {
  widget_id: string;
  as_of: string;
  scope_label: string;
  data: T;
}

export interface KpiData {
  value: number | string | null;
  unit: 'number' | 'percent' | 'money' | 'hours';
  delta?: number | null;
  delta_label?: string;
  /** Which direction is good — drives the trend colour. */
  good?: 'up' | 'down';
  hint?: string;
}

export interface SeriesData {
  x: string;
  keys: { key: string; label: string }[];
  rows: Record<string, string | number | null>[];
  unit?: 'number' | 'percent' | 'money' | 'hours';
}

export interface TableData {
  columns: { key: string; label: string; align?: 'left' | 'right' | 'center'; type?: 'text' | 'number' | 'money' | 'percent' | 'date' | 'status' }[];
  rows: Record<string, string | number | null>[];
  link?: string;
}

export interface TodayShiftData {
  shift: { name: string; start: string; end: string; location: string; department: string } | null;
  punch: { status: 'not_yet_in' | 'checked_in' | 'checked_out' | 'on_leave' | 'weekly_off'; in_at?: string | null; out_at?: string | null };
  blocked?: string | null;
}

export interface LeaveBalanceData {
  balances: { type: string; available: number; total: number }[];
}

export interface NextShiftsData {
  shifts: { date: string; name: string; start: string; end: string; department: string }[];
}

export interface PayslipData {
  period: string;
  net_pay: string;
  gross: string;
  paid_on: string;
}

export interface CredentialReminderData {
  items: { id: string; label: string; expiry_date: string; days: number | null; status: string }[];
}

export interface PendingRequestsData {
  items: { id: string; title: string; kind: string; status: string; created_at: string; link: string }[];
}

/* ---------------- Reports ---------------- */

export type ReportCategory = 'attendance' | 'roster' | 'leave' | 'payroll' | 'statutory' | 'compliance' | 'workforce';
export type ColumnType = 'text' | 'number' | 'money' | 'date' | 'percent' | 'status' | 'masked';

export interface ReportColumn {
  key: string;
  label: string;
  type: ColumnType;
}

export type ParamType = 'date_range' | 'month' | 'facility' | 'department' | 'employment_type' | 'status';

export interface ReportParam {
  key: string;
  label: string;
  type: ParamType;
  options?: { value: string; label: string }[];
}

export interface ReportDef {
  id: string;
  name: string;
  description: string;
  category: ReportCategory;
  kind: 'standard' | 'compliance' | 'adhoc';
  locked: boolean;
  version: string;
  columns: ReportColumn[];
  params: ReportParam[];
  can_export: boolean;
  can_schedule: boolean;
  export_denied_reason?: string | null;
  schedule_denied_reason?: string | null;
  owner_name?: string | null;
  shared_with?: string[];
  dataset?: string | null;
  sign_off_required?: boolean;
}

export interface RunResult {
  status: 'success';
  columns: ReportColumn[];
  rows: Record<string, string | number | null>[];
  total: number;
  page: number;
  page_size: number;
  as_of: string;
  scope_label: string;
  totals?: Record<string, string | number | null> | null;
  masked_columns: string[];
  watermark?: string | null;
}

export interface JobAccepted {
  status: 'queued';
  job_id: string;
  message: string;
}

export interface JobStatus {
  job_id: string;
  status: 'queued' | 'running' | 'success' | 'failed';
  progress: number;
  result?: RunResult;
  error?: string | null;
}

export interface Output {
  id: string;
  report_id: string;
  report_name: string;
  format: 'csv' | 'xlsx' | 'pdf';
  status: 'queued' | 'ready' | 'failed';
  size_kb: number | null;
  row_count: number | null;
  requested_by_name: string;
  created_at: string;
  retain_until: string;
  source: 'manual' | 'schedule';
}

export interface Dataset {
  id: string;
  name: string;
  subject_area: string;
  dimensions: { key: string; label: string }[];
  measures: { key: string; label: string; unit: 'number' | 'hours' | 'money' | 'days' }[];
  pii_fields: string[];
}

export type Aggregation = 'sum' | 'average' | 'count' | 'min' | 'max';

export interface AdhocQuery {
  dataset: string;
  dimensions: string[];
  measures: string[];
  aggregation: Aggregation;
  filters: { facility?: string; department?: string; employment_type?: string; from?: string; to?: string };
  sort?: string;
  top_n?: number | null;
}

export interface AdhocPreview {
  columns: ReportColumn[];
  rows: Record<string, string | number | null>[];
  total_groups: number;
  capped: boolean;
}

export type Cadence = 'daily' | 'weekly' | 'monthly' | 'period_end' | 'one_off';

export interface Schedule {
  id: string;
  report_id: string;
  report_name: string;
  name: string;
  cadence: Cadence;
  time: string;
  weekday?: number | null;
  day_of_month?: number | null;
  run_on?: string | null;
  formats: ('csv' | 'xlsx' | 'pdf')[];
  recipients: string[];
  distribution_list_id?: string | null;
  distribution_list_name?: string | null;
  burst_by?: 'facility' | 'department' | null;
  active: boolean;
  next_run: string | null;
  owner_name: string;
  last_run?: { status: 'success' | 'partial' | 'failed'; at: string; delivered: number; failed: number } | null;
}

export interface ScheduleRun {
  id: string;
  schedule_id: string;
  started_at: string;
  finished_at: string;
  status: 'success' | 'partial' | 'failed';
  row_count: number;
  deliveries: { recipient: string; status: 'delivered' | 'failed'; error?: string | null }[];
}

export interface DistributionList {
  id: string;
  name: string;
  members: string[];
  facility_scope: string;
}
