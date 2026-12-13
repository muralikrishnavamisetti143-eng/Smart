import type { EmployeeRef } from '@/api/lookups';

/* ------------------------------------------------------------------ */
/* Requisitions                                                        */
/* ------------------------------------------------------------------ */

export type RequisitionStatus = 'draft' | 'submitted' | 'under_review' | 'approved' | 'rejected' | 'open' | 'filled' | 'closed';

export const EMPLOYMENT_TYPES = ['permanent', 'contract', 'visiting_consultant', 'locum', 'intern', 'outsourced'] as const;
export type EmploymentType = (typeof EMPLOYMENT_TYPES)[number];

export interface HistoryEntry {
  id: string;
  at: string;
  by_name: string;
  action: string;
  note?: string | null;
}

export interface Requisition {
  id: string;
  req_no: string;
  title: string;
  facility_id: string;
  facility_name?: string;
  department_id: string;
  department_name?: string;
  designation_id: string;
  designation_name?: string;
  grade_id?: string | null;
  grade_code?: string | null;
  employment_type: EmploymentType;
  headcount: number;
  filled_count: number;
  target_date?: string | null;
  justification: string;
  clinical: boolean;
  required_credentials: string[];
  /** Budget indicator vs sanctioned headcount for the department/designation. */
  budget: { sanctioned: number; current: number; in_pipeline: number; requested: number; over_budget: boolean };
  over_budget_reason?: string | null;
  requested_by: EmployeeRef | null;
  status: RequisitionStatus;
  approval_id?: string | null;
  decision_comment?: string | null;
  decided_by_name?: string | null;
  job_ids: string[];
  history: HistoryEntry[];
  created_at: string;
  updated_at: string;
  /** Server-computed allowed actions for the current user. */
  can: { edit: boolean; submit: boolean; review: boolean; approve: boolean; publish: boolean; close: boolean };
}

export interface RequisitionInput {
  title: string;
  facility_id: string;
  department_id: string;
  designation_id: string;
  grade_id?: string;
  employment_type: EmploymentType;
  headcount: number;
  target_date?: string;
  justification: string;
  required_credentials: string[];
  over_budget_reason?: string;
}

/* ------------------------------------------------------------------ */
/* Jobs                                                                */
/* ------------------------------------------------------------------ */

export type JobStatus = 'draft' | 'published' | 'closed';
export type JobVisibility = 'internal' | 'public';

export interface JobPosting {
  id: string;
  slug: string;
  requisition_id: string;
  req_no?: string;
  title: string;
  description: string;
  requirements?: string;
  location: string;
  facility_id: string;
  department_id: string;
  department_name?: string;
  employment_type: EmploymentType;
  channels: string[];
  visibility: JobVisibility;
  status: JobStatus;
  published_at?: string | null;
  closing_at?: string | null;
  headcount: number;
  application_count: number;
  stage_counts: Record<Stage, number>;
  created_at: string;
}

export interface JobInput {
  requisition_id: string;
  title: string;
  description: string;
  requirements?: string;
  location: string;
  channels: string[];
  visibility: JobVisibility;
  closing_at: string;
}

/* ------------------------------------------------------------------ */
/* Candidates & applications                                           */
/* ------------------------------------------------------------------ */

export const STAGES = ['applied', 'screened', 'interview', 'selected', 'offer', 'hired'] as const;
export type Stage = (typeof STAGES)[number];
export type ApplicationStatus = 'active' | 'rejected' | 'withdrawn' | 'hired';

export interface CandidateNote {
  id: string;
  by_name: string;
  at: string;
  text: string;
}

export interface CandidateCredential {
  type: string;
  issuing_body: string;
  number: string;
  expiry_date?: string | null;
}

export interface Candidate {
  id: string;
  name: string;
  email: string;
  phone: string;
  source: string;
  location?: string;
  current_role?: string;
  experience_years?: number;
  skills: string[];
  resume_file_name?: string | null;
  resume_summary?: string;
  consent_version?: string | null;
  consent_at?: string | null;
  prior_employee_id?: string | null;
  duplicate_of?: string | null;
  rating?: number | null;
  notes: CandidateNote[];
  /** HR / recruiter only — omitted for interviewers and hiring managers. */
  credentials?: CandidateCredential[];
  background_check?: { status: string; provider?: string; remarks?: string } | null;
  restricted?: boolean;
  created_at: string;
}

export interface Application {
  id: string;
  candidate_id: string;
  candidate: { id: string; name: string; email?: string; phone?: string; current_role?: string; experience_years?: number; rating?: number | null };
  job_id: string;
  job_title: string;
  department_name?: string;
  stage: Stage;
  status: ApplicationStatus;
  source: string;
  submitted_at: string;
  stage_entered_at: string;
  version: number;
  flags: { duplicate: boolean; rehire: boolean };
  close_reason?: string | null;
  interviews_total: number;
  feedback_pending: number;
  offer_status?: OfferStatus | null;
  history: HistoryEntry[];
}

export interface CandidateDetail extends Candidate {
  applications: Application[];
  interviews: Interview[];
  offers: Offer[];
  timeline: HistoryEntry[];
}

export interface CandidateInput {
  name: string;
  email: string;
  phone: string;
  source: string;
  job_id: string;
  current_role?: string;
  experience_years?: number;
  resume_file_name?: string;
  force?: boolean;
}

/* ------------------------------------------------------------------ */
/* Interviews                                                          */
/* ------------------------------------------------------------------ */

export type InterviewMode = 'in_person' | 'online';
export type InterviewStatus = 'scheduled' | 'completed' | 'cancelled' | 'no_show';
export type Recommendation = 'proceed' | 'hold' | 'reject';

export const INTERVIEW_ROUNDS = ['Screening', 'Clinical / Technical', 'Panel', 'HR'] as const;
export const FEEDBACK_CRITERIA = [
  { key: 'clinical_competence', label: 'Clinical / technical competence' },
  { key: 'communication', label: 'Communication' },
  { key: 'patient_focus', label: 'Patient focus & safety' },
  { key: 'culture_fit', label: 'Teamwork / culture fit' },
] as const;

export interface InterviewFeedback {
  interviewer_id: string;
  interviewer_name: string;
  scores: Record<string, number>;
  comments: string;
  recommendation: Recommendation;
  submitted_at: string;
}

export interface Interview {
  id: string;
  application_id: string;
  candidate_id: string;
  candidate_name: string;
  job_title: string;
  round: string;
  interviewers: EmployeeRef[];
  scheduled_at: string;
  duration_min: number;
  mode: InterviewMode;
  location?: string | null;
  meeting_link?: string | null;
  status: InterviewStatus;
  feedback: InterviewFeedback[];
  feedback_pending: string[];
  average_score?: number | null;
  my_feedback_due: boolean;
  is_my_interview: boolean;
}

export interface InterviewInput {
  round: string;
  interviewer_ids: string[];
  scheduled_at: string;
  duration_min: number;
  mode: InterviewMode;
  location?: string;
  meeting_link?: string;
}

export interface FeedbackInput {
  scores: Record<string, number>;
  comments: string;
  recommendation: Recommendation;
}

/* ------------------------------------------------------------------ */
/* Offers                                                              */
/* ------------------------------------------------------------------ */

export type OfferStatus = 'sent' | 'accepted' | 'declined' | 'superseded';

export interface OfferTemplate {
  id: string;
  name: string;
  body: string;
  merge_fields: string[];
}

export interface Offer {
  id: string;
  application_id: string;
  candidate_id: string;
  candidate_name: string;
  job_title: string;
  designation: string;
  department_name?: string;
  ctc: string;
  joining_date: string;
  template_id: string;
  letter: string;
  status: OfferStatus;
  version: number;
  sent_at: string;
  responded_at?: string | null;
  decline_reason?: string | null;
  onboarding_id?: string | null;
  created_by_name?: string;
}

export interface OfferInput {
  template_id: string;
  designation: string;
  ctc: string;
  joining_date: string;
  terms?: string;
}

/* ------------------------------------------------------------------ */
/* Onboarding                                                          */
/* ------------------------------------------------------------------ */

export type OnboardingStatus = 'pre_boarding' | 'in_progress' | 'activated';
export type DocStatus = 'missing' | 'uploaded' | 'verified' | 'rejected';
export type VerificationStatus = 'pending' | 'verified' | 'rejected';
export type TaskStatus = 'pending' | 'in_progress' | 'completed';

export interface OnboardingDocument {
  id: string;
  type: string;
  label: string;
  mandatory: boolean;
  status: DocStatus;
  file_name?: string | null;
  uploaded_at?: string | null;
  uploaded_by?: 'candidate' | 'hr';
  reject_reason?: string | null;
}

export interface CredentialVerification {
  id: string;
  type: 'registration' | 'licence' | 'qualification' | 'certification';
  label: string;
  issuing_body: string;
  number: string;
  issue_date?: string | null;
  expiry_date?: string | null;
  mandatory: boolean;
  verification_status: VerificationStatus;
  evidence_name?: string | null;
  submitted_by_id?: string | null;
  submitted_by_name: string;
  verified_by_name?: string | null;
  verified_at?: string | null;
  reject_reason?: string | null;
  can_verify: boolean;
  cannot_verify_reason?: string | null;
}

export interface OnboardingTask {
  id: string;
  onboarding_id: string;
  name: string;
  category: 'asset' | 'system_access' | 'orientation' | 'induction' | 'hr' | 'other';
  owner_team: string;
  owner?: EmployeeRef | null;
  due_date: string;
  mandatory: boolean;
  status: TaskStatus;
  completed_at?: string | null;
  overdue: boolean;
}

export interface GateItem {
  code: 'DOC_MISSING' | 'CREDENTIAL_NOT_VERIFIED' | 'TASK_INCOMPLETE' | 'BACKGROUND_CHECK' | 'PERSONAL_DETAILS';
  label: string;
}

export interface Onboarding {
  id: string;
  candidate_id: string;
  application_id: string;
  offer_id: string;
  candidate_name: string;
  email: string;
  phone: string;
  job_title: string;
  designation_id: string;
  designation_name?: string;
  department_id: string;
  department_name?: string;
  facility_id: string;
  employment_type: EmploymentType;
  grade_id?: string | null;
  reporting_manager_id?: string | null;
  joining_date: string;
  clinical: boolean;
  status: OnboardingStatus;
  preboarding_token: string;
  preboarding_link_sent_at?: string | null;
  personal_details?: PersonalDetails | null;
  documents: OnboardingDocument[];
  credentials: CredentialVerification[];
  tasks: OnboardingTask[];
  background_check: { status: 'not_started' | 'in_progress' | 'clear' | 'flagged'; provider?: string | null; remarks?: string | null };
  gate: { passed: boolean; missing: GateItem[] };
  progress: number;
  employee_id?: string | null;
  employee_code?: string | null;
  activated_at?: string | null;
  created_at: string;
}

export interface PersonalDetails {
  dob: string;
  gender: string;
  blood_group?: string;
  address: string;
  emergency_contact_name: string;
  emergency_contact_phone: string;
  emergency_contact_relation?: string;
}

export interface ActivationResult {
  employee_id: string;
  employee_code: string;
  name: string;
}

/* ------------------------------------------------------------------ */
/* Dashboard, reports, portal                                          */
/* ------------------------------------------------------------------ */

export interface RecruitmentDashboard {
  open_requisitions: number;
  pending_approval: number;
  published_jobs: number;
  active_candidates: number;
  offers_pending: number;
  onboarding_in_progress: number;
  activation_blocked: number;
  avg_time_to_hire_days: number | null;
  funnel: { stage: Stage; count: number }[];
  upcoming_interviews: Interview[];
  recent_applications: Application[];
}

export interface ReportResult {
  key: string;
  title: string;
  columns: { key: string; label: string }[];
  rows: Record<string, string | number | null>[];
}

export interface PortalJob {
  privacy_notice?: { version: string; text: string };
  id: string;
  slug: string;
  title: string;
  description: string;
  requirements?: string;
  location: string;
  department_name?: string;
  employment_type: EmploymentType;
  published_at?: string | null;
  closing_at?: string | null;
}

/** Version of the candidate privacy notice the apply form shows (sent with consent). */
export const PORTAL_CONSENT_VERSION = 'privacy-v2.1-2026';

export interface PortalApplyInput {
  name: string;
  email: string;
  phone: string;
  source: string;
  resume_file_name: string;
  resume_size_kb: number;
  cover_note?: string;
  consent: boolean;
  consent_version: string;
}

export interface PortalPreboarding {
  candidate_name: string;
  job_title: string;
  department_name?: string;
  joining_date: string;
  clinical: boolean;
  status: OnboardingStatus;
  personal_details?: PersonalDetails | null;
  documents: Pick<OnboardingDocument, 'id' | 'label' | 'mandatory' | 'status' | 'file_name' | 'reject_reason'>[];
  credentials: Pick<CredentialVerification, 'id' | 'label' | 'issuing_body' | 'verification_status' | 'evidence_name' | 'mandatory'>[];
  tasks: { name: string; due_date: string; status: TaskStatus }[];
}
