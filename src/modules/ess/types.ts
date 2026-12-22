/** Types for the Employee Self-Service module (ESS web portal + §31.1/31.3/31.6/31.7/31.8/31.10). */
import type { EmployeeRef } from '@/api/lookups';

/* ------------------------------------------------------------------ */
/* Approvals (shared engine, served by core handlers)                  */
/* ------------------------------------------------------------------ */
export type ApprovalStatus = 'pending' | 'approved' | 'rejected' | 'cancelled';

export interface ApprovalItem {
  id: string;
  entity_type: string;
  entity_id: string;
  module: string;
  title: string;
  summary?: string;
  link?: string;
  requester_id: string;
  requester?: EmployeeRef | null;
  approver_id?: string | null;
  approver_role?: string | null;
  step_no: number;
  total_steps: number;
  status: ApprovalStatus;
  decision_comment?: string;
  decided_by?: string;
  decided_at?: string;
  created_at: string;
  meta?: Record<string, unknown>;
}

/* ------------------------------------------------------------------ */
/* Notifications (core)                                                */
/* ------------------------------------------------------------------ */
export interface NotificationItem {
  id: string;
  title: string;
  body?: string;
  link?: string;
  read: boolean;
  created_at: string;
}

/* ------------------------------------------------------------------ */
/* Service desk / tickets (§31.3 + §31.8 share one ticket engine)      */
/* ------------------------------------------------------------------ */
export type TicketCategory = 'IT' | 'HR';
export type TicketPriority = 'low' | 'medium' | 'high' | 'urgent';
export type TicketStatus = 'open' | 'assigned' | 'in_progress' | 'awaiting_info' | 'resolved' | 'closed';
export type CommentVisibility = 'public' | 'internal';

export interface TicketEvent {
  id: string;
  event_type: 'created' | 'assigned' | 'status_changed' | 'comment' | 'info_requested' | 'reopened' | 'team_changed';
  old_value?: string | null;
  new_value?: string | null;
  actor_id: string;
  actor_name: string;
  comment?: string;
  file_ref?: string | null;
  visibility: CommentVisibility;
  timestamp: string;
}

export interface Ticket {
  id: string;
  ticket_no: string;
  requester_id: string;
  requester: EmployeeRef | null;
  category: TicketCategory;
  subcategory: string;
  subject: string;
  description: string;
  priority: TicketPriority;
  status: TicketStatus;
  assigned_team: TicketCategory;
  assigned_to: string | null;
  assignee: EmployeeRef | null;
  hr_private: boolean;
  attachment?: { name: string; size: number } | null;
  due_at: string;
  created_at: string;
  updated_at: string;
  resolved_at?: string | null;
  closed_at?: string | null;
  events: TicketEvent[];
  /** Server-computed: what the caller may do. */
  can_act?: boolean;
  is_requester?: boolean;
}

export interface TicketCreate {
  category: TicketCategory;
  subcategory: string;
  subject: string;
  description: string;
  priority: TicketPriority;
  hr_private?: boolean;
  attachment?: { name: string; size: number } | null;
}

/* ------------------------------------------------------------------ */
/* Complaint board & feedback (§31.7)                                  */
/* ------------------------------------------------------------------ */
export type CaseType = 'complaint' | 'feedback' | 'suggestion';
export type Confidentiality = 'normal' | 'confidential' | 'anonymous';
export type CaseStatus = 'submitted' | 'under_review' | 'awaiting_info' | 'action_taken' | 'closed';

export interface CaseAction {
  id: string;
  action: 'submitted' | 'assigned' | 'note' | 'info_requested' | 'response' | 'status_changed' | 'closed';
  note?: string;
  actor_name: string;
  visibility: 'submitter' | 'internal';
  timestamp: string;
}

export interface EmployeeCase {
  id: string;
  case_no: string;
  type: CaseType;
  category: string;
  subject: string;
  description: string;
  confidentiality: Confidentiality;
  /** Null for reviewers when the case is anonymous. */
  submitter: EmployeeRef | null;
  is_mine: boolean;
  status: CaseStatus;
  assigned_to: string | null;
  assignee: EmployeeRef | null;
  outcome_note?: string | null;
  created_at: string;
  updated_at: string;
  closed_at?: string | null;
  actions: CaseAction[];
}

/* ------------------------------------------------------------------ */
/* Separation (§31.1)                                                  */
/* ------------------------------------------------------------------ */
export type SeparationStatus = 'pending_manager' | 'pending_hr' | 'approved' | 'completed' | 'withdrawn';

export interface ExitInterview {
  conducted_on: string;
  interviewer_name?: string;
  primary_reason: string;
  would_rejoin: 'yes' | 'no' | 'maybe';
  rating: number;
  comments?: string;
}

export interface ExitRecord {
  handover_status: 'not_started' | 'in_progress' | 'completed';
  exit_interview: ExitInterview | null;
  document_refs: string[];
  separation_date: string | null;
}

export interface SeparationEvent {
  id: string;
  title: string;
  note?: string;
  actor_name: string;
  timestamp: string;
}

export interface Separation {
  id: string;
  sep_no: string;
  employee_id: string;
  employee: EmployeeRef | null;
  initiated_by: string;
  initiated_by_name: string;
  separation_type: 'resignation' | 'retirement' | 'contract_end' | 'termination';
  reason_category: string;
  reason: string;
  submitted_at: string;
  notice_period_days: number;
  earliest_lwd: string;
  proposed_lwd: string;
  early_release_requested: boolean;
  confirmed_lwd: string | null;
  status: SeparationStatus;
  manager_comment?: string | null;
  manager_recommendation?: 'supported' | 'not_supported' | null;
  hr_comment?: string | null;
  exit_record: ExitRecord;
  access_revocation_at?: string | null;
  fnf_status?: 'not_started' | 'initiated' | 'settled';
  clearance?: { total: number; done: number };
  events: SeparationEvent[];
  created_at: string;
  updated_at: string;
}

export type ClearanceDepartment = 'IT' | 'Finance' | 'Admin' | 'Department' | 'HR';
export type ClearanceStatus = 'pending' | 'in_progress' | 'completed' | 'waived';

export interface ClearanceTask {
  id: string;
  separation_id: string;
  employee?: EmployeeRef | null;
  department: ClearanceDepartment;
  title: string;
  owner_id: string;
  owner: EmployeeRef | null;
  due_date: string;
  status: ClearanceStatus;
  remarks?: string | null;
  completed_at?: string | null;
  created_at: string;
}

export interface MySeparationResponse {
  current: Separation | null;
  history: Separation[];
  notice_period_days: number;
  earliest_lwd: string;
  employee_status: string;
}

/* ------------------------------------------------------------------ */
/* Announcements & directory                                           */
/* ------------------------------------------------------------------ */
export type AnnouncementPriority = 'high' | 'medium' | 'low';
export type AnnouncementCategory = 'general' | 'event' | 'hr' | 'holiday' | 'celebration' | 'training' | 'safety' | 'it' | 'clinical';
export type AnnouncementStatus = 'draft' | 'scheduled' | 'published' | 'unpublished' | 'archived';

export interface Announcement {
  id: string;
  title: string;
  body: string;
  category: AnnouncementCategory;
  priority: AnnouncementPriority;
  audience: { type: 'all' | 'facility' | 'department'; facility_id?: string | null; department_id?: string | null };
  audience_label: string;
  pinned: boolean;
  author_name: string;
  published_at: string;
  expires_at?: string | null;
}

/** Administration → Announcements row (backend `/announcements/manage`). */
export interface AdminAnnouncement {
  id: string;
  title: string;
  body: string;
  category: AnnouncementCategory;
  category_label: string;
  priority: AnnouncementPriority;
  priority_label: string;
  status: AnnouncementStatus;
  status_label: string;
  audience: { type: 'all' | 'facility' | 'department'; ids: string[] };
  audience_label: string;
  audience_names: string[];
  publish_at?: string | null;
  published_at?: string | null;
  expires_at?: string | null;
  expired: boolean;
  require_ack: boolean;
  pinned: boolean;
  author_name?: string;
  created_at: string;
  version: number;
}

export interface AdminAnnouncementInput {
  title: string;
  body: string;
  category: AnnouncementCategory;
  priority: AnnouncementPriority;
  audience: { type: 'all' | 'department'; ids: string[] };
  publish_at: string | null;
  expires_at: string | null;
  require_ack: boolean;
  pinned: boolean;
}

export interface AnnouncementMeta {
  categories: { key: AnnouncementCategory; label: string }[];
  priorities: { key: AnnouncementPriority; label: string }[];
  statuses: { key: AnnouncementStatus; label: string }[];
}

export interface DirectoryEntry {
  id: string;
  name: string;
  designation: string | null;
  department: string | null;
  facility: string | null;
  official_email: string;
  official_phone: string;
}

/* ------------------------------------------------------------------ */
/* Birthdays (§31.6)                                                   */
/* ------------------------------------------------------------------ */
export interface BirthdayEntry {
  employee_id: string;
  name: string;
  department: string | null;
  designation: string | null;
  /** "DD MMM" only — the year of birth is never exposed. */
  day_month: string;
  days_away: number;
  is_today: boolean;
}

export interface BirthdaysResponse {
  today: BirthdayEntry[];
  upcoming: BirthdayEntry[];
  next_upcoming: BirthdayEntry | null;
}

export interface BirthdayPreference {
  visibility: 'everyone' | 'department' | 'hidden';
  notify_me: boolean;
}

/* ------------------------------------------------------------------ */
/* Account & security                                                  */
/* ------------------------------------------------------------------ */
export interface DeviceSession {
  id: string;
  device_name: string;
  platform: 'web' | 'android' | 'ios';
  client: string;
  app_version?: string | null;
  location: string;
  ip_masked: string;
  last_seen: string;
  created_at: string;
  current: boolean;
  status: 'active' | 'revoked';
}

export type NotificationChannel = 'in_app' | 'email' | 'push' | 'sms';

export interface NotificationPrefCategory {
  category: string;
  label: string;
  description: string;
  mandatory: boolean;
  channels: Record<NotificationChannel, boolean>;
}

export interface NotificationPrefs {
  categories: NotificationPrefCategory[];
  quiet_hours: { enabled: boolean; start: string; end: string };
}

/* ------------------------------------------------------------------ */
/* My Requests hub (BFF aggregate)                                     */
/* ------------------------------------------------------------------ */
export interface MyRequestItem {
  id: string;
  kind: 'helpdesk' | 'case' | 'separation';
  ref_no: string;
  title: string;
  category: string;
  status: string;
  created_at: string;
  updated_at: string;
  link: string;
  timeline: { id: string; title: string; note?: string; actor?: string; at: string }[];
}
