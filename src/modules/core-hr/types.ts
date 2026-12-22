/** Core HR (Module 1) types — Employee Master, lifecycle, org, change requests. */

export type LifecycleState = 'pre_boarding' | 'probation' | 'confirmed' | 'on_notice' | 'suspended' | 'separated';

export const LIFECYCLE_LABEL: Record<LifecycleState, string> = {
  pre_boarding: 'Pre-boarding',
  probation: 'Probation',
  confirmed: 'Confirmed',
  on_notice: 'On notice',
  suspended: 'Suspended',
  separated: 'Separated',
};

export type EmploymentType = 'permanent' | 'contract' | 'visiting_consultant' | 'locum' | 'intern' | 'trainee' | 'outsourced';

export const EMPLOYMENT_TYPE_LABEL: Record<EmploymentType, string> = {
  permanent: 'Permanent',
  contract: 'Contract',
  visiting_consultant: 'Visiting consultant',
  locum: 'Locum',
  intern: 'Intern',
  trainee: 'Trainee',
  outsourced: 'Outsourced / housekeeping',
};

export type LifecycleAction = 'confirm' | 'extend_probation' | 'transfer' | 'promote' | 'suspend' | 'reinstate' | 'resign' | 'withdraw_resignation' | 'terminate' | 'exit_complete' | 'rehire';

export const ACTION_LABEL: Record<LifecycleAction, string> = {
  confirm: 'Confirm',
  extend_probation: 'Extend probation',
  transfer: 'Transfer',
  promote: 'Promote / change grade',
  suspend: 'Suspend',
  reinstate: 'Reinstate',
  resign: 'Record resignation',
  withdraw_resignation: 'Withdraw resignation',
  terminate: 'Terminate',
  exit_complete: 'Complete exit',
  rehire: 'Rehire',
};

export interface EmployeeListItem {
  id: string;
  employee_code: string | null;
  full_name: string;
  photo_url: string | null;
  designation: string;
  department: string;
  department_id: string;
  facility: string;
  facility_id: string;
  employment_type: EmploymentType;
  lifecycle_state: LifecycleState;
  work_email: string;
  phone: string;
  date_of_joining: string;
  staff_category: 'clinical' | 'non_clinical' | 'support';
}

export interface EmergencyContact {
  name: string;
  relation?: string;
  phone: string;
}

/** Structured postal address (backend AddressIn). */
export interface PostalAddress {
  line1: string;
  line2: string;
  city: string;
  state: string;
  postalCode: string;
  notes: string;
}

export type WorkPreference = 'office' | 'remote' | 'hybrid';

export interface EmployeeDetail extends EmployeeListItem {
  /* ---- extra HR fields (contract C) ---- */
  fatherName?: string;
  motherName?: string;
  category?: string;
  subDepartmentId?: string | null;
  /** Job title as entered (falls back to the designation name). */
  jobTitle?: string;
  jobDescription?: string;
  assetDescription?: string;
  reportsView?: boolean;
  workPreference?: WorkPreference | null;
  /** Manually entered code (employment.employee_code) or, once activated, the employee code. */
  employeeCode?: string | null;
  presentAddress?: PostalAddress | null;
  permanentAddress?: PostalAddress | null;
  /** Statutory numbers as returned (PAN masked by the backend). */
  statutory?: { pan?: string | null; uan?: string | null; pfNo?: string | null; esiNo?: string | null } | null;
  title?: string;
  first_name: string;
  middle_name?: string;
  last_name: string;
  gender: 'female' | 'male' | 'other';
  dob: string | null;
  blood_group?: string;
  nationality?: string;
  marital_status?: string;
  national_id_masked?: string | null;
  personal_email?: string;
  official_phone?: string;
  present_address?: string;
  permanent_address?: string;
  emergency_contact?: EmergencyContact;
  designation_id: string;
  grade_id: string;
  grade?: string;
  reporting_manager_id: string | null;
  reporting_manager?: { id: string; name: string; employee_code: string } | null;
  work_location?: string;
  probation_end_date?: string | null;
  confirmation_date?: string | null;
  notice_period_days?: number;
  clinical?: { registration_no?: string; council?: string; specialisation?: string; qualifications?: string } | null;
  clinical_access: 'active' | 'pending_verification' | 'blocked' | 'not_applicable';
  payroll_refs?: { grade_band?: string; bank_account_masked?: string | null; pan_masked?: string | null; pf_no?: string | null; esi_no?: string | null } | null;
  compliance?: { background_check: 'pending' | 'cleared' | 'flagged' | 'not_required'; document_checklist: 'complete' | 'incomplete' };
  scheduled_changes?: { id: string; action: LifecycleAction; effective_date: string; summary: string; status?: 'scheduled' | 'pending_approval' }[];
  allowed_actions: LifecycleAction[];
  viewer: {
    can_edit_core: boolean;
    can_edit_personal: boolean;
    can_view_sensitive: boolean;
    can_lifecycle: boolean;
    lifecycle_initiate_only: boolean;
    is_self: boolean;
  };
  version: number;
  updated_at: string;
}

export interface HistoryEvent {
  id: string;
  employee_id: string;
  event_type: string;
  from?: string | null;
  to?: string | null;
  effective_date: string;
  reason?: string;
  actor_name: string;
  timestamp: string;
  status: 'applied' | 'scheduled' | 'pending_approval';
}

export interface ChangeRequest {
  id: string;
  employee_id: string;
  employee: { id: string; name: string; employee_code: string; department?: string } | null;
  changes: { field: string; label: string; old_value: string | null; new_value: string }[];
  reason?: string;
  status: 'pending' | 'approved' | 'rejected';
  decided_by_name?: string;
  decision_reason?: string;
  created_at: string;
  decided_at?: string;
}

export interface ImportRowResult {
  row: number;
  name: string;
  status: 'valid' | 'error' | 'warning';
  messages: string[];
}

export interface ImportResult {
  mode: 'dry_run' | 'commit';
  total: number;
  valid: number;
  errors: number;
  warnings: number;
  rows: ImportRowResult[];
  committed?: number;
}

export interface OrgChartNode {
  id: string;
  name: string;
  employee_code: string;
  designation: string;
  department: string;
  reports: OrgChartNode[];
}

export interface EmployeeFormValues {
  title?: string;
  first_name: string;
  middle_name?: string;
  last_name: string;
  dob: string;
  gender: string;
  blood_group?: string;
  nationality?: string;
  marital_status?: string;
  national_id?: string;
  personal_email?: string;
  work_email?: string;
  phone: string;
  official_phone?: string;
  present_address?: string;
  permanent_address?: string;
  emergency_name: string;
  emergency_relation?: string;
  emergency_phone: string;
  facility_id: string;
  department_id: string;
  designation_id: string;
  grade_id: string;
  employment_type: string;
  date_of_joining: string;
  reporting_manager_id?: string;
  probation_months?: string;
  notice_period_days?: string;
  registration_no?: string;
  council?: string;
  specialisation?: string;
  qualifications?: string;
  duplicate_override_reason?: string;
  /* ---- extra HR fields (all optional so older callers keep working) ---- */
  father_name?: string;
  mother_name?: string;
  category?: string;
  sub_department_id?: string;
  job_title?: string;
  job_description?: string;
  asset_description?: string;
  reports_view?: boolean;
  work_preference?: string;
  /** Manual employee ID on create (blank = generated on activation). */
  employee_code?: string;
  /** Structured present (home) address; when set it wins over the free-text present_address. */
  present_line1?: string;
  present_line2?: string;
  present_city?: string;
  present_state?: string;
  present_postal_code?: string;
  present_notes?: string;
  permanent_same?: boolean;
  permanent_line1?: string;
  permanent_line2?: string;
  permanent_city?: string;
  permanent_state?: string;
  permanent_postal_code?: string;
  pan?: string;
  uan?: string;
  pf_no?: string;
  esi_no?: string;
}
