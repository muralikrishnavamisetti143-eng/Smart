/**
 * Attendance & Geo-fencing (Module 3) + Attendance Devices & Kiosks (Module 4) — entity types.
 * Timestamps are UTC ISO strings; business dates are `YYYY-MM-DD` in the organisation timezone.
 */
import type { EmployeeRef } from '@/api/lookups';

export type { EmployeeRef };

/* ------------------------------------------------------------------ */
/* Punch / events                                                      */
/* ------------------------------------------------------------------ */

export type PunchDirection = 'in' | 'out';
export type PunchSource = 'mobile' | 'web' | 'kiosk' | 'card';
export type PunchValidation = 'accepted' | 'flagged' | 'rejected';
export type PunchReason =
  | 'OUTSIDE_GEOFENCE'
  | 'LOW_ACCURACY'
  | 'MOCK_LOCATION'
  | 'LOCATION_REQUIRED'
  | 'SOURCE_NOT_ALLOWED'
  | 'HOME_NOT_REGISTERED'
  | 'CLOCK_SKEW'
  | 'MANUAL_RESOLUTION';

export type LocationStatus = 'inside' | 'outside' | 'unknown' | 'not_required';
export type ReviewStatus = 'pending' | 'accepted' | 'rejected';

export interface LatLng {
  lat: number;
  lng: number;
}

export interface PunchEvent {
  id: string;
  employee_id: string;
  employee?: EmployeeRef | null;
  timestamp: string;
  work_date: string;
  direction: PunchDirection;
  source: PunchSource;
  validation: PunchValidation;
  reason_code?: PunchReason | null;
  reason_message?: string | null;
  location_status: LocationStatus;
  fence_name?: string | null;
  accuracy_m?: number | null;
  /** Present only for viewers allowed to see precise coordinates. */
  location?: LatLng | null;
  location_masked: boolean;
  mock_flag: boolean;
  client_punch_id?: string | null;
  device_name?: string | null;
  review_status?: ReviewStatus | null;
  review_reason?: string | null;
  reviewed_by?: EmployeeRef | null;
  reviewed_at?: string | null;
}

export interface PunchPayload {
  direction: PunchDirection;
  source: 'web' | 'mobile';
  client_punch_id: string;
  device_time: string;
  location?: (LatLng & { accuracy_m: number }) | null;
  mock_flag?: boolean;
}

export interface PunchResult {
  result: PunchValidation;
  reason_code?: PunchReason | null;
  message: string;
  duplicate?: boolean;
  event: PunchEvent;
  next_direction: PunchDirection;
}

/** Body of the 422 error returned for a rejected punch (error.details). */
export interface PunchRejection {
  reason_code: PunchReason;
  message: string;
}

/* ------------------------------------------------------------------ */
/* Shifts / daily                                                      */
/* ------------------------------------------------------------------ */

export interface ShiftInfo {
  code: string;
  name: string;
  start: string; // HH:mm local
  end: string; // HH:mm local
  crosses_midnight: boolean;
}

export type DailyStatus =
  | 'present'
  | 'late'
  | 'early_out'
  | 'half_day'
  | 'absent'
  | 'on_leave'
  | 'holiday'
  | 'weekly_off'
  | 'not_yet_in'
  | 'in_progress'
  | 'no_shift';

export interface DailyRecord {
  id: string;
  employee_id: string;
  work_date: string;
  shift: ShiftInfo | null;
  first_in: string | null;
  last_out: string | null;
  worked_minutes: number;
  late_minutes: number;
  early_minutes: number;
  ot_minutes: number;
  ot_approved: boolean;
  night_minutes: number;
  status: DailyStatus;
  /** missing_out, missing_in, flagged_pending, out_of_fence, regularized, corrected … */
  flags: string[];
  regularized: boolean;
  corrected: boolean;
  correction_reason?: string | null;
  locked: boolean;
}

export interface AttendanceSummary {
  present: number;
  late: number;
  early_out: number;
  half_day: number;
  absent: number;
  on_leave: number;
  weekly_off: number;
  holiday: number;
  worked_hours: number;
  ot_hours: number;
  ot_pending_hours: number;
  late_minutes: number;
  regularized: number;
}

export type WorkMode = 'office' | 'work_from_home' | 'hybrid' | 'field' | 'anywhere';

export interface WorkModeInfo {
  mode: WorkMode;
  effective_from: string | null;
  is_default: boolean;
  /** For hybrid: whether today is an office day. */
  today_rule?: 'office' | 'home' | null;
  allowed_sources: PunchSource[];
}

export interface MyToday {
  work_date: string;
  employee: EmployeeRef;
  shift: ShiftInfo | null;
  work_mode: WorkModeInfo;
  record: DailyRecord | null;
  events: PunchEvent[];
  next_direction: PunchDirection;
  period_locked: boolean;
  accuracy_threshold_m: number;
  fences: { id: string; name: string; type: GeoFenceType; center: LatLng | null; radius_m: number | null }[];
}

export interface MyAttendance {
  from: string;
  to: string;
  days: DailyRecord[];
  summary: AttendanceSummary;
  regularizations_this_month: number;
  regularization_limit: number;
}

export interface DayDetail {
  employee: EmployeeRef;
  record: DailyRecord | null;
  events: PunchEvent[];
  regularizations: Regularization[];
  location_masked: boolean;
  events_retained: boolean;
}

/* ------------------------------------------------------------------ */
/* Team / live / exceptions                                            */
/* ------------------------------------------------------------------ */

export interface TeamCell {
  status: DailyStatus;
  code: string;
  first_in?: string | null;
  last_out?: string | null;
  flags?: string[];
}

export interface TeamRow {
  employee: EmployeeRef & { department_id: string; facility_id: string };
  days: Record<string, TeamCell>;
  totals: { present: number; late: number; absent: number; on_leave: number; weekly_off: number; ot_hours: number };
}

export interface TeamAttendance {
  from: string;
  to: string;
  dates: string[];
  rows: TeamRow[];
  total: number;
}

export type LiveStatus = 'present' | 'late' | 'absent' | 'on_leave' | 'not_yet_in' | 'checked_out' | 'off_duty';

export interface LiveStaff {
  employee: EmployeeRef;
  department_id: string;
  facility_id: string;
  status: LiveStatus;
  shift: ShiftInfo | null;
  first_in?: string | null;
  last_out?: string | null;
  late_minutes?: number;
  work_mode: WorkMode;
  source?: PunchSource | null;
  flagged?: boolean;
}

export interface LiveDepartment {
  department_id: string;
  department_name: string;
  facility_id: string;
  active_shift: ShiftInfo | null;
  /** null = no roster requirement for the slot → coverage not asserted. */
  required: number | null;
  on_duty: number;
  present: number;
  late: number;
  absent: number;
  on_leave: number;
  not_yet_in: number;
  checked_out: number;
  below_minimum: boolean;
}

export interface LiveBoard {
  as_of: string;
  departments: LiveDepartment[];
  staff: LiveStaff[];
  totals: Record<LiveStatus, number>;
}

export type ExceptionType = 'no_show' | 'late' | 'missing_punch' | 'out_of_fence' | 'flagged_punch' | 'mock_location' | 'low_accuracy';

export interface AttendanceException {
  id: string;
  type: ExceptionType;
  severity: 'high' | 'medium' | 'low';
  employee: EmployeeRef;
  work_date: string;
  timestamp?: string | null;
  detail: string;
  event_id?: string | null;
  review_status?: ReviewStatus | null;
  can_review: boolean;
}

/* ------------------------------------------------------------------ */
/* Regularisation                                                      */
/* ------------------------------------------------------------------ */

export type RegularizationType = 'missed_in' | 'missed_out' | 'missed_both' | 'wrong_time' | 'off_site';
export type RegularizationStatus = 'pending' | 'approved' | 'rejected' | 'cancelled';

export interface Regularization {
  id: string;
  employee_id: string;
  employee: EmployeeRef | null;
  work_date: string;
  type: RegularizationType;
  original: { first_in: string | null; last_out: string | null; status: DailyStatus | null; location_status?: LocationStatus | null };
  requested_in: string | null;
  requested_out: string | null;
  reason: string;
  evidence_ref?: string | null;
  status: RegularizationStatus;
  approver: EmployeeRef | null;
  approval_id?: string | null;
  decided_by?: EmployeeRef | null;
  decided_at?: string | null;
  decision_reason?: string | null;
  raised_by?: EmployeeRef | null;
  on_behalf: boolean;
  created_at: string;
  can_decide: boolean;
  period_locked: boolean;
}

export interface RegularizationPayload {
  employee_id?: string;
  work_date: string;
  type: RegularizationType;
  requested_in: string | null;
  requested_out: string | null;
  reason: string;
  evidence_ref?: string | null;
}

/* ------------------------------------------------------------------ */
/* Geo-fences & work modes                                             */
/* ------------------------------------------------------------------ */

export type GeoFenceType = 'facility' | 'home' | 'zone';
export type GeoFenceShape = 'circle' | 'polygon';

export interface GeoFence {
  id: string;
  name: string;
  type: GeoFenceType;
  facility_id: string | null;
  facility_name?: string | null;
  employee_id?: string | null;
  employee?: EmployeeRef | null;
  shape: GeoFenceShape;
  center: LatLng | null;
  radius_m: number | null;
  /** [lat, lng] vertices */
  polygon: [number, number][] | null;
  accuracy_threshold_m: number;
  low_accuracy_action: 'reject' | 'flag';
  reject_mock_location: boolean;
  effective_from: string;
  status: 'active' | 'inactive';
  updated_at: string;
  updated_by?: string | null;
}

export type GeoFencePayload = Omit<GeoFence, 'id' | 'facility_name' | 'employee' | 'updated_at' | 'updated_by'>;

export interface WorkModePolicy {
  mode: WorkMode;
  label: string;
  location_rule: string;
  allowed_sources: PunchSource[];
  on_failure: 'reject' | 'flag';
  selfie_required: boolean;
}

export interface WorkModeAssignment {
  employee: EmployeeRef & { department_id: string; facility_id: string };
  mode: WorkMode;
  home_fence_id: string | null;
  home_fence_name?: string | null;
  zone_fence_ids: string[];
  office_days: number[];
  effective_from: string | null;
  assigned_by?: string | null;
  updated_at?: string | null;
  is_default: boolean;
  scheduled_change?: { mode: WorkMode; effective_from: string } | null;
}

export interface WorkModeAssignPayload {
  employee_ids?: string[];
  department_id?: string;
  mode: WorkMode;
  home_fence_id?: string | null;
  zone_fence_ids?: string[];
  office_days?: number[];
  effective_from: string;
}

/* ------------------------------------------------------------------ */
/* Map / periods / reports                                             */
/* ------------------------------------------------------------------ */

export interface MapPoint {
  id: string;
  employee: EmployeeRef | null;
  timestamp: string;
  direction: PunchDirection;
  validation: PunchValidation;
  source: PunchSource;
  inside: boolean | null;
  lat: number;
  lng: number;
}

export interface MapAggregate {
  facility_id: string;
  facility_name: string;
  lat: number;
  lng: number;
  inside: number;
  outside: number;
  flagged: number;
  total: number;
}

export interface PunchMap {
  date: string;
  precise: boolean;
  points: MapPoint[];
  aggregates: MapAggregate[];
  fences: GeoFence[];
}

export interface AttendancePeriod {
  id: string;
  period: string; // YYYY-MM
  label: string;
  start_date: string;
  end_date: string;
  facility_scope: string; // 'all' | facility id
  facility_name: string;
  status: 'open' | 'locked';
  locked_at?: string | null;
  locked_by?: EmployeeRef | null;
  unlocked_at?: string | null;
  unlock_reason?: string | null;
  stats: { employees: number; pending_regularizations: number; pending_flagged: number; missing_punches: number };
}

export type ReportKey =
  | 'daily_register'
  | 'late_early'
  | 'absenteeism'
  | 'overtime'
  | 'muster_roll'
  | 'work_mode_summary'
  | 'geofence_exceptions'
  | 'regularizations';

export interface ReportColumn {
  key: string;
  label: string;
  align?: 'left' | 'right' | 'center';
}

export interface ReportResult {
  key: ReportKey;
  title: string;
  from: string;
  to: string;
  columns: ReportColumn[];
  rows: Record<string, string | number | null>[];
  generated_at: string;
}

/* ------------------------------------------------------------------ */
/* Devices & kiosks                                                    */
/* ------------------------------------------------------------------ */

export type DeviceType = 'kiosk' | 'reader' | 'app';
export type DeviceLifecycle = 'provisioned' | 'active' | 'decommissioned';
export type DeviceHealth = 'online' | 'offline' | 'degraded' | 'never_seen' | 'decommissioned';
export type IdentificationMethod = 'pin' | 'qr' | 'card';

export interface KioskConfig {
  identification_methods: IdentificationMethod[];
  lockdown: boolean;
  display_photo: boolean;
  assigned_entry_point: string;
  auto_reset_seconds: number;
}

export interface Device {
  id: string;
  device_code: string;
  name: string;
  type: DeviceType;
  facility_id: string | null;
  facility_name?: string | null;
  entry_point: string | null;
  assigned_employee?: EmployeeRef | null;
  status: DeviceLifecycle;
  health: DeviceHealth;
  token_ref: string | null;
  token_issued_at: string | null;
  app_version: string | null;
  outdated: boolean;
  last_heartbeat: string | null;
  last_sync: string | null;
  pending_count: number;
  battery: number | null;
  kiosk_config: KioskConfig | null;
  issues: string[];
  created_at: string;
  decommissioned_at?: string | null;
}

export interface DevicePayload {
  name: string;
  device_code: string;
  type: DeviceType;
  facility_id?: string | null;
  entry_point?: string | null;
  assigned_employee_id?: string | null;
}

export interface TokenIssue {
  device_id: string;
  token: string;
  token_ref: string;
  issued_at: string;
}

export interface DeviceHealthSummary {
  as_of: string;
  latest_version: string;
  devices: Device[];
  counts: Record<'online' | 'offline' | 'degraded' | 'never_seen', number>;
  channel_volume: { channel: string; count: number }[];
}

export type DeviceAlertType = 'offline' | 'stale_sync' | 'large_buffer' | 'low_battery' | 'outdated_version';

export interface DeviceAlert {
  id: string;
  device_id: string;
  device_name: string;
  device_code: string;
  facility_name: string | null;
  type: DeviceAlertType;
  severity: 'critical' | 'warning';
  message: string;
  since: string | null;
  acknowledged: boolean;
  acknowledged_by?: string | null;
  acknowledged_at?: string | null;
}

export type EnrollmentChannel = 'pin' | 'qr' | 'mobile' | 'web';

export interface Enrollment {
  id: string;
  employee: EmployeeRef | null;
  employee_id: string;
  channel: EnrollmentChannel;
  status: 'active' | 'revoked' | 'locked';
  pin_set: boolean;
  enrolled_at: string;
  enrolled_by?: string | null;
  locked_until?: string | null;
}

export interface AccessCard {
  id: string;
  card_uid: string;
  employee: EmployeeRef | null;
  employee_id: string;
  status: 'active' | 'revoked';
  issued_at: string;
  revoked_at?: string | null;
  revoke_reason?: string | null;
}

export type CaptureStatus = 'ingested' | 'duplicate' | 'quarantined';

export interface CaptureLog {
  id: string;
  client_punch_id: string;
  device_id: string | null;
  device_name: string | null;
  channel: PunchSource;
  employee: EmployeeRef | null;
  direction: PunchDirection;
  device_time: string;
  server_time: string;
  status: CaptureStatus;
  reason?: string | null;
  identifier_masked?: string | null;
  clock_skew_s?: number | null;
  resolution?: { status: 'resolved' | 'discarded'; employee?: EmployeeRef | null; note: string; by?: string | null; at: string } | null;
}

/* Kiosk (public, device-token authenticated) */

export interface KioskSession {
  device: { id: string; name: string; device_code: string; facility_name: string | null; entry_point: string | null };
  config: KioskConfig;
  server_time: string;
  org_name: string;
}

export interface KioskIdentity {
  identify_token: string;
  employee: { id: string; name: string; employee_code: string; department?: string; designation?: string; photo_url?: string | null };
  shift: ShiftInfo | null;
  next_direction: PunchDirection;
  last_punch: { direction: PunchDirection; timestamp: string } | null;
}

export interface KioskPunchResult {
  capture_id: string;
  status: CaptureStatus;
  validation: PunchValidation;
  direction: PunchDirection;
  timestamp: string;
  employee_name: string;
  message: string;
}
