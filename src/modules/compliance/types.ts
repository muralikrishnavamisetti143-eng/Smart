import type { EmployeeRef } from '@/api/lookups';

/** Credential lifecycle (engine-derived — never hand-set in the UI). */
export type CredentialStatus = 'captured' | 'active' | 'expiring' | 'expired' | 'restricted' | 'rejected';
export type VerificationState = 'pending' | 'verified' | 'rejected';
export type ComplianceState = 'compliant' | 'non_compliant' | 'expiring' | 'in_grace';
export type DocumentStatus = 'pending_verification' | 'verified' | 'rejected' | 'expired' | 'active';
export type VirusScan = 'pending' | 'clean' | 'quarantined';

export interface HistoryEntry {
  at: string;
  action: string;
  by_name: string;
  note?: string | null;
}

export interface CredentialType {
  key: string;
  label: string;
  primary_source_required: boolean;
  default_authority_id?: string;
}

export interface IssuingAuthority {
  id: string;
  name: string;
  type: string;
  jurisdiction: string;
  verification_method: string;
  contact?: string;
}

export interface PendingRenewal {
  /** Backend: id of the renewal record (verification targets it). */
  id?: string;
  number: string;
  issue_date: string;
  expiry_date: string;
  evidence_file_name?: string;
  submitted_by: string;
  submitted_by_name: string;
  submitted_at: string;
}

export interface Credential {
  id: string;
  employee_id: string;
  employee: EmployeeRef | null;
  cred_type: string;
  cred_type_label: string;
  number: string;
  authority_id: string;
  authority_name: string;
  issue_date: string;
  expiry_date: string;
  status: CredentialStatus;
  verification_status: VerificationState;
  primary_source_required: boolean;
  primary_source_confirmed: boolean;
  primary_source_note?: string | null;
  submitted_by: string;
  submitted_by_name: string;
  submitted_at: string;
  verified_by_name?: string | null;
  verified_at?: string | null;
  verification_method?: string | null;
  verification_notes?: string | null;
  reject_reason?: string | null;
  evidence_file_name?: string | null;
  pending_renewal?: PendingRenewal | null;
  days_to_expiry: number | null;
  blocking: boolean;
  grace_days: number;
  history: HistoryEntry[];
  /** Server-computed: viewer may verify (has right, did not submit, something pending). */
  can_verify: boolean;
  /** Server-computed: viewer may renew/edit (self or manager of documents). */
  can_renew: boolean;
}

export interface DocVersion {
  id: string;
  version_no: number;
  file_name: string;
  size_kb: number;
  hash: string;
  uploaded_by_name: string;
  uploaded_at: string;
  signed: boolean;
  virus_scan: VirusScan;
  note?: string | null;
}

export interface DocumentType {
  id: string;
  name: string;
  category: 'identity' | 'qualification' | 'contract' | 'licence' | 'health' | 'disciplinary' | 'policy' | 'statutory' | 'training' | 'other';
  sensitive: boolean;
  signing: 'none' | 'ack' | 'sign';
  has_expiry: boolean;
}

export interface ComplianceDocument {
  id: string;
  owner_employee_id: string;
  owner: EmployeeRef | null;
  type_id: string;
  type_name: string;
  category: DocumentType['category'];
  sensitive: boolean;
  /** Viewer cannot access the content (sensitive without grant, or manager view). */
  locked: boolean;
  facility_id: string;
  department_id: string;
  title: string;
  status: DocumentStatus;
  issue_date?: string | null;
  expiry_date?: string | null;
  days_to_expiry: number | null;
  reference_no?: string | null;
  tags: string[];
  current_version_no: number;
  sealed: boolean;
  uploaded_by: string;
  uploaded_by_name: string;
  uploaded_at: string;
  verified_by_name?: string | null;
  verified_at?: string | null;
  reject_reason?: string | null;
  versions?: DocVersion[];
  history?: HistoryEntry[];
  can_verify: boolean;
  can_add_version: boolean;
}

export interface ChecklistItem {
  requirement_id: string;
  name: string;
  kind: 'document' | 'credential';
  blocking: boolean;
  state: ComplianceState;
  detail: string;
  document_id?: string | null;
  credential_id?: string | null;
}

export interface EmployeeDocumentsResponse {
  items: ComplianceDocument[];
  checklist: ChecklistItem[];
  completeness_pct: number | null;
  can_upload: boolean;
}

export interface FitnessBlock {
  id: string;
  employee_id: string;
  employee: EmployeeRef | null;
  requirement_id: string;
  requirement_name: string;
  credential_id?: string | null;
  reason: string;
  scope: string[];
  raised_at: string;
  cleared_at?: string | null;
  cleared_reason?: string | null;
  override_by_name?: string | null;
  override_reason?: string | null;
  override_until?: string | null;
  state: 'active' | 'overridden' | 'cleared';
}

export interface EmployeeCredentialsResponse {
  employee: EmployeeRef | null;
  items: Credential[];
  requirements: ChecklistItem[];
  fitness_block: FitnessBlock | null;
  can_add: boolean;
}

export interface RequirementAppliesTo {
  cadres?: string[];
  designation_ids?: string[];
  department_ids?: string[];
  employment_types?: string[];
}

export interface ComplianceRequirement {
  id: string;
  name: string;
  kind: 'credential' | 'document' | 'training';
  type_key: string;
  type_label: string;
  applies_to: RequirementAppliesTo;
  applies_to_label: string;
  blocking: boolean;
  grace_days: number;
  validity_rule: string;
  version: number;
  effective_from: string;
  applicable_count: number;
  compliant_count: number;
}

export interface ComplianceDashboard {
  evaluated_at: string;
  credentials: { active: number; expiring: number; expired: number; in_grace: number; restricted: number; captured: number; rejected: number; total: number };
  employees: { compliant: number; expiring: number; in_grace: number; non_compliant: number; total: number; compliant_pct: number | null };
  expiry_windows: { d30: number; d60: number; d90: number };
  active_blocks: number;
  pending_verifications: number;
  policy_ack: { campaigns: number; acknowledged: number; targeted: number; pct: number | null };
  certificates_expiring_90: number;
  open_findings: number;
  by_department: { department_id: string; department: string; compliant: number; expiring: number; in_grace: number; non_compliant: number }[];
  expiring_soon: Credential[];
}

export type SignatureState = 'draft' | 'sent' | 'viewed' | 'signed' | 'acknowledged' | 'completed' | 'declined' | 'expired';

export interface Signer {
  employee_id: string;
  employee: EmployeeRef | null;
  order: number;
  role: 'signer' | 'countersigner' | 'acknowledger';
  status: 'pending' | 'viewed' | 'signed' | 'acknowledged' | 'declined';
  acted_at?: string | null;
  decline_reason?: string | null;
}

export interface SignatureRequest {
  id: string;
  title: string;
  document_id?: string | null;
  version_no: number;
  kind: 'sign' | 'ack';
  mode: 'sequential' | 'parallel';
  signers: Signer[];
  state: SignatureState;
  deadline: string;
  created_by_name: string;
  created_at: string;
  doc_hash: string;
  events: HistoryEntry[];
  /** Server-computed: the current user has an action to take now. */
  my_action?: 'sign' | 'acknowledge' | null;
}

export interface AckCampaign {
  id: string;
  title: string;
  document_title: string;
  version: string;
  target_label: string;
  due_date: string;
  status: 'active' | 'closed';
  created_by_name: string;
  created_at: string;
  targeted: number;
  acknowledged: number;
  pct: number | null;
  my_acknowledged?: boolean;
  i_am_targeted?: boolean;
}

export interface AckCampaignStatus extends AckCampaign {
  outstanding: (EmployeeRef & { reminded_at?: string | null })[];
  done: (EmployeeRef & { acknowledged_at: string; version_acked: string })[];
}

export interface AuditPack {
  id: string;
  name: string;
  standard: 'NABH' | 'JCI' | 'Internal';
  facility_id: string;
  facility_name: string;
  department_id?: string | null;
  department_name?: string | null;
  as_of: string;
  scope: string[];
  status: 'queued' | 'compiling' | 'ready' | 'failed';
  progress: number;
  created_by_name: string;
  created_at: string;
  files: { name: string; records: number; description: string }[];
}

export interface IsoItem {
  id: string;
  title: string;
  standard: string;
  control_ref: string;
  owner_id: string;
  owner: EmployeeRef | null;
  status: 'compliant' | 'in_progress' | 'non_compliant' | 'overdue';
  review_frequency: 'monthly' | 'quarterly' | 'half_yearly' | 'annual';
  next_review_date: string;
  days_to_review: number | null;
  evidence: { id: string; file_name: string; uploaded_at: string; uploaded_by_name: string; note?: string | null }[];
}

export interface IsoCertificate {
  id: string;
  title: string;
  standard: string;
  issuer: string;
  certificate_no: string;
  issue_date: string;
  expiry_date: string;
  scope: string;
  file_ref?: string | null;
  status: 'active' | 'expiring' | 'expired';
  days_to_expiry: number | null;
}

export interface IsoFinding {
  id: string;
  source: string;
  severity: 'low' | 'medium' | 'high' | 'critical';
  description: string;
  item_id?: string | null;
  item_label?: string | null;
  owner_id: string;
  owner: EmployeeRef | null;
  due_date: string;
  remediation?: string | null;
  evidence_ref?: string | null;
  closure_status: 'open' | 'in_progress' | 'closed';
  closed_at?: string | null;
  closed_by_name?: string | null;
  overdue: boolean;
}

export interface SignedUrl {
  url: string;
  expires_at: string;
  file_name: string;
}
