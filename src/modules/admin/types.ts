/** Types for the Company Administration module (spec 07 + overview §15, §31.5, §31.11). */
import type { DataScope, RoleCode } from '@/auth/rbac';

export type ActiveStatus = 'active' | 'inactive';

/** Every config entity carries an optimistic-concurrency version. */
export interface Versioned {
  version: number;
  updated_at?: string;
  updated_by?: string | null;
}

/* ------------------------------------------------------------------ */
/* Summary / impact                                                    */
/* ------------------------------------------------------------------ */
export interface AdminSummary {
  facilities: number;
  facilities_incomplete: number;
  departments: number;
  master_types: number;
  master_values: number;
  policies: number;
  policies_scheduled: number;
  workflows: number;
  workflows_draft: number;
  templates: number;
  templates_draft: number;
  users: number;
  users_locked: number;
  users_mfa: number;
  roles: number;
  custom_roles: number;
  custom_fields: number;
  directors: number;
  integrations: number;
  integrations_unhealthy: number;
  retention_rules: number;
}

export interface ImpactReport {
  entity: 'facility' | 'department' | 'designation' | 'grade';
  id: string;
  active_staff: number;
  total_staff: number;
  departments?: number;
  child_departments?: number;
  blocking: boolean;
  message: string;
}

export interface FacilitySetupStatus {
  facility_id: string;
  has_address: boolean;
  has_geofence: boolean;
  has_calendar: boolean;
  has_policy: boolean;
  departments: number;
  active_staff: number;
  calendar_ref: string | null;
  calendar_name: string | null;
  default_shift_template: string | null;
  complete: boolean;
}

export interface FacilitySetup {
  facility_id: string;
  calendar_ref: string | null;
  default_shift_template: string | null;
  working_hours: string | null;
  version: number;
}

export interface HolidayCalendarRef {
  id: string;
  name: string;
  year: number;
  holidays: number;
}

/* ------------------------------------------------------------------ */
/* Master data (§31.11)                                                */
/* ------------------------------------------------------------------ */
export interface MasterAttributeDef {
  key: string;
  label: string;
  type: 'text' | 'number' | 'boolean';
}

export interface MasterType {
  type: string;
  label: string;
  description: string;
  owner_module: string;
  attributes: MasterAttributeDef[];
  count: number;
  active_count: number;
}

export interface MasterValue extends Versioned {
  id: string;
  type: string;
  code: string;
  label: string;
  description?: string | null;
  active: boolean;
  sort_order: number;
  effective_from: string;
  effective_to?: string | null;
  attributes: Record<string, string | number | boolean | null>;
  in_use_count: number;
  created_at: string;
}

/* ------------------------------------------------------------------ */
/* Policy engine                                                       */
/* ------------------------------------------------------------------ */
export type PolicyArea = 'attendance' | 'overtime' | 'leave' | 'probation_notice' | 'payroll';
export type PolicyScope = 'group' | 'facility' | 'department' | 'grade';

export interface PolicyFieldDef {
  name: string;
  label: string;
  type: 'number' | 'decimal' | 'boolean' | 'select' | 'time' | 'text';
  unit?: string;
  options?: { value: string; label: string }[];
  min?: number;
  max?: number;
  help?: string;
}

export interface PolicyDefinition {
  key: string;
  area: PolicyArea;
  label: string;
  description: string;
  fields: PolicyFieldDef[];
  overridable_at: PolicyScope[];
}

export type PolicyValue = Record<string, string | number | boolean>;

export interface Policy extends Versioned {
  id: string;
  key: string;
  area: PolicyArea;
  scope: PolicyScope;
  scope_ref: string | null;
  scope_label: string;
  value: PolicyValue;
  effective_from: string;
  status: 'active' | 'scheduled' | 'superseded' | 'inactive';
  notes?: string | null;
  created_at: string;
  created_by_name?: string;
}

export interface PolicyMeta {
  definitions: PolicyDefinition[];
  locked_through: string | null;
  precedence: PolicyScope[];
}

export interface ResolvedField {
  name: string;
  label: string;
  value: string | number | boolean | null;
  source_scope: PolicyScope | null;
  source_label: string | null;
  policy_id: string | null;
  policy_version: number | null;
  effective_from: string | null;
}

export interface PolicyResolution {
  key: string;
  as_of: string;
  context: { facility?: string | null; department?: string | null; grade?: string | null; employee?: string | null };
  fields: ResolvedField[];
  chain: { scope: PolicyScope; label: string; policy_id: string; version: number; effective_from: string; value: PolicyValue }[];
}

/* ------------------------------------------------------------------ */
/* Workflows                                                           */
/* ------------------------------------------------------------------ */
export type ApproverType = 'role' | 'manager' | 'department_head' | 'specific_user';

export interface Approver {
  type: ApproverType;
  role?: string | null;
  user_id?: string | null;
  user_name?: string | null;
}

export interface StepCondition {
  field: string;
  op: 'gt' | 'gte' | 'lt' | 'lte' | 'eq' | 'neq';
  value: string;
}

export interface WorkflowStep {
  id: string;
  name: string;
  approvers: Approver[];
  /** all = parallel, every approver must approve; any = first approver decides. */
  mode: 'all' | 'any';
  /** Step runs only when the condition holds; otherwise it is skipped. */
  condition?: StepCondition | null;
  escalation?: { after_hours: number; to_role: string } | null;
  /** Next step id or 'END'. */
  next: string;
  action?: 'none' | 'payout' | 'notify_hr' | 'create_record' | null;
}

export interface WorkflowDefinition extends Versioned {
  id: string;
  key: string;
  name: string;
  applies_to: string;
  description?: string | null;
  condition_fields: { field: string; label: string }[];
  steps: WorkflowStep[];
  published_version: number | null;
  published_at: string | null;
  has_unpublished_changes: boolean;
  active: boolean;
  in_flight: number;
}

export interface WorkflowVersion {
  id: string;
  workflow_id: string;
  version: number;
  steps: WorkflowStep[];
  notes?: string | null;
  published_at: string;
  published_by_name: string;
}

export interface WorkflowIssue {
  step_id?: string;
  message: string;
}

/* ------------------------------------------------------------------ */
/* Templates                                                           */
/* ------------------------------------------------------------------ */
export type TemplateChannel = 'email' | 'sms' | 'push' | 'in_app' | 'whatsapp';
export type DocTemplateType = 'offer' | 'appointment' | 'contract' | 'certificate' | 'experience' | 'relieving' | 'payslip';

export interface Template extends Versioned {
  id: string;
  kind: 'notification' | 'document';
  name: string;
  event?: string | null;
  doc_type?: DocTemplateType | null;
  channel?: TemplateChannel | null;
  locale: string;
  subject?: string | null;
  body: string;
  merge_fields: string[];
  status: 'active' | 'draft' | 'inactive';
}

export interface MergeField {
  key: string;
  label: string;
  sample: string;
  group: string;
}

export interface TemplateEvent {
  event: string;
  label: string;
  module: string;
}

/* ------------------------------------------------------------------ */
/* Users & roles                                                       */
/* ------------------------------------------------------------------ */
export interface AdminUser {
  id: string;
  username: string;
  email: string;
  employee: { id: string; employee_code: string; name: string; department?: string; designation?: string; facility_id?: string; status?: string } | null;
  roles: RoleCode[];
  custom_role_ids: string[];
  role_labels: string[];
  data_scope: DataScope;
  facility_scope: string[];
  status: 'active' | 'pending' | 'locked' | 'disabled';
  /** Display name (non-employee users) or the linked employee's name. */
  name?: string | null;
  /** Open invitation of a pending user. */
  invite?: { id: string; expires_at: string; expired: boolean; last_sent_at?: string | null } | null;
  mfa_enabled: boolean;
  last_login_at: string | null;
  password_reset_sent_at?: string | null;
  created_at?: string | null;
  version: number;
}

export interface AdminRole extends Versioned {
  id: string;
  code?: string;
  name: string;
  description?: string | null;
  system: boolean;
  permissions: string[];
  data_scope: DataScope;
  facility_scope: string[];
  active: boolean;
  user_count: number;
  cloned_from?: string | null;
  /** Granted to users created or invited without a role (one role at most). */
  default_for_new_users?: boolean;
}

export interface PermissionDef {
  code: string;
  module: string;
  action: string;
  /** Human description (backend catalogue). */
  label?: string;
  sensitive: boolean;
}

export interface PermissionCatalogue {
  modules: { module: string; label: string; permissions: PermissionDef[] }[];
  grantor_permissions: string[];
}

/* ------------------------------------------------------------------ */
/* Settings / SSO / integrations / retention                           */
/* ------------------------------------------------------------------ */
export interface SystemSettings extends Versioned {
  branding: { org_name: string; short_name: string; primary_color: string; logo_data_url: string | null; tagline: string };
  localisation: { language: string; date_format: string; time_format: '12h' | '24h'; currency: string; timezone: string; week_start: 'monday' | 'sunday' };
  fiscal_year: { start_month: number; current_label: string };
  employee_code: { pattern: string; padding: number; next_seq: number };
  security: {
    session_timeout_min: number;
    concurrent_sessions: number;
    password: { min_length: number; require_upper: boolean; require_number: boolean; require_symbol: boolean; expiry_days: number; history: number; lockout_attempts: number; lockout_minutes: number };
    mfa: { policy: 'optional' | 'required_admins' | 'required_all'; methods: string[] };
    jwt: { access_ttl_min: number; refresh_ttl_days: number };
  };
}

export type SettingsSection = 'branding' | 'localisation' | 'fiscal_year' | 'employee_code' | 'security';

export interface SsoConfig extends Versioned {
  enabled: boolean;
  protocol: 'saml' | 'oauth';
  idp_name: string;
  saml: { entity_id: string; sso_url: string; slo_url: string; certificate_set: boolean; name_id_format: string };
  oauth: { issuer: string; client_id: string; authorize_url: string; token_url: string; scopes: string; client_secret_set: boolean };
  attribute_mapping: { email: string; employee_code: string };
  fallback_password_login: boolean;
  last_test?: { ok: boolean; message: string; at: string } | null;
}

export interface Integration extends Versioned {
  id: string;
  type: 'sms' | 'email' | 'whatsapp' | 'bank' | 'accounting' | 'device_connector' | 'push';
  name: string;
  provider: string;
  enabled: boolean;
  status: 'healthy' | 'degraded' | 'failing' | 'disabled';
  config: Record<string, string>;
  secret_set: boolean;
  last_checked_at: string | null;
  last_error?: string | null;
  queued?: number;
}

export interface RetentionRule extends Versioned {
  id: string;
  record_type: string;
  label: string;
  retention_years: number;
  trigger: 'after_exit' | 'after_creation' | 'after_closure';
  action: 'archive' | 'anonymise' | 'delete';
  legal_basis: string;
  active: boolean;
  min_years: number;
}

/* ------------------------------------------------------------------ */
/* Custom fields (§31.11)                                              */
/* ------------------------------------------------------------------ */
export type CustomFieldType = 'text' | 'textarea' | 'number' | 'date' | 'select' | 'multiselect' | 'boolean' | 'email' | 'phone';

export interface CustomField extends Versioned {
  id: string;
  entity_type: string;
  field_key: string;
  label: string;
  data_type: CustomFieldType;
  required: boolean;
  options: { value: string; label: string }[];
  options_ref?: string | null;
  validation: { min?: number | null; max?: number | null; max_length?: number | null; regex?: string | null };
  help_text?: string | null;
  section?: string | null;
  visible_roles: string[];
  editable_roles: string[];
  sort_order: number;
  active: boolean;
}

/* ------------------------------------------------------------------ */
/* Directors contact book (§31.5)                                      */
/* ------------------------------------------------------------------ */
export type VisibilityTier = 'all' | 'leadership' | 'admin';

export const DIRECTOR_FIELDS = ['official_email', 'official_phone', 'mobile', 'office_location', 'assistant', 'notes'] as const;
export type DirectorField = (typeof DIRECTOR_FIELDS)[number];

export interface DirectorContact extends Versioned {
  id: string;
  name: string;
  designation: string;
  company: string;
  department?: string | null;
  official_email: string | null;
  official_phone: string | null;
  mobile: string | null;
  office_location: string | null;
  assistant: string | null;
  notes: string | null;
  visibility: VisibilityTier;
  field_visibility: Record<DirectorField, VisibilityTier>;
  active: boolean;
  sort_order: number;
  hidden_fields?: DirectorField[];
}

/* ------------------------------------------------------------------ */
/* Audit                                                               */
/* ------------------------------------------------------------------ */
export interface AuditEntry {
  id: string;
  actor_id: string;
  actor_name: string;
  action: string;
  entity: string;
  entity_id: string;
  before: unknown;
  after: unknown;
  ip?: string;
  timestamp: string;
}
