/**
 * Real-backend (FastAPI Module 12) shapes → compliance frontend types.
 * The backend presenters already return most display fields (labels, can_verify, days_to_expiry …);
 * these mappers rename the remaining fields and fill safe defaults.
 */
import { env } from '@/config/env';
import type { EmployeeRef } from '@/api/lookups';
import type {
  AckCampaign,
  AckCampaignStatus,
  AuditPack,
  ComplianceDashboard,
  ComplianceRequirement,
  Credential,
  FitnessBlock,
  IsoCertificate,
  IsoFinding,
  IsoItem,
  SignatureRequest,
} from './types';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Be = Record<string, any>;

const s = (v: unknown) => (v === null || v === undefined ? '' : String(v));

/** Backend signed URLs are paths under the API origin (e.g. /api/v1/files/…); make them absolute. */
export function absoluteUrl(url: string): string {
  try {
    return new URL(url, env.apiBaseUrl).href;
  } catch {
    return url;
  }
}

export const toRef = (e: Be | null | undefined): EmployeeRef | null =>
  e ? { id: s(e.id), employee_code: s(e.employee_code), name: s(e.name), department: e.department ?? undefined, designation: e.designation ?? undefined, photo_url: null } : null;

export const fromBeCredential = (c: Be): Credential => ({
  id: c.id,
  employee_id: c.employee_id,
  employee: toRef(c.employee),
  cred_type: s(c.cred_type),
  cred_type_label: s(c.cred_type_label || c.name),
  number: s(c.number),
  authority_id: s(c.authority_id),
  authority_name: s(c.authority_name || c.issuing_body),
  issue_date: s(c.issue_date),
  expiry_date: s(c.expiry_date),
  status: c.status,
  verification_status: c.verification_status ?? 'pending',
  primary_source_required: !!c.primary_source_required,
  primary_source_confirmed: !!c.primary_source_confirmed,
  primary_source_note: c.primary_source_note ?? null,
  submitted_by: s(c.submitted_by),
  submitted_by_name: s(c.submitted_by_name),
  submitted_at: s(c.submitted_at || c.created_at),
  verified_by_name: c.verified_by_name ?? null,
  verified_at: c.verified_at ?? null,
  verification_method: c.verification_method ?? null,
  verification_notes: c.verification_notes ?? null,
  reject_reason: c.reject_reason ?? null,
  evidence_file_name: c.evidence_file_name ?? null,
  pending_renewal: c.pending_renewal
    ? {
        id: c.pending_renewal.id,
        number: s(c.pending_renewal.number),
        issue_date: s(c.pending_renewal.issue_date),
        expiry_date: s(c.pending_renewal.expiry_date),
        evidence_file_name: c.pending_renewal.evidence_file_name ?? undefined,
        submitted_by: s(c.pending_renewal.submitted_by),
        submitted_by_name: s(c.pending_renewal.submitted_by_name),
        submitted_at: s(c.pending_renewal.submitted_at),
      }
    : null,
  days_to_expiry: c.days_to_expiry ?? null,
  blocking: !!c.blocking,
  grace_days: Number(c.grace_days ?? 0),
  history: (c.history ?? []).map((h: Be) => ({ at: s(h.at), action: s(h.action), by_name: s(h.by_name), note: h.note ?? null })),
  can_verify: !!c.can_verify,
  can_renew: !!c.can_renew,
});

export const fromBeBlock = (b: Be): FitnessBlock => ({
  id: b.id,
  employee_id: b.employee_id,
  employee: toRef(b.employee),
  requirement_id: s(b.requirement_id),
  requirement_name: s(b.requirement_name),
  credential_id: b.credential_id ?? null,
  reason: s(b.reason),
  scope: Array.isArray(b.scope) ? b.scope : ['clinical_duty'],
  raised_at: s(b.raised_at),
  cleared_at: b.cleared_at ?? null,
  cleared_reason: b.cleared_reason ?? b.clear_reason ?? null,
  override_by_name: b.override_by_name ?? null,
  override_reason: b.override_reason ?? null,
  override_until: b.override_until ?? null,
  state: b.state ?? (b.status === 'active' ? 'active' : 'cleared'),
});

export const fromBeDashboard = (d: Be): ComplianceDashboard => ({
  evaluated_at: s(d.evaluated_at),
  credentials: { active: 0, expiring: 0, expired: 0, in_grace: 0, restricted: 0, captured: 0, rejected: 0, total: 0, ...(d.credentials ?? {}) },
  employees: { compliant: 0, expiring: 0, in_grace: 0, non_compliant: 0, total: 0, compliant_pct: null, ...(d.employees ?? {}) },
  expiry_windows: { d30: 0, d60: 0, d90: 0, ...(d.expiry_windows ?? {}) },
  active_blocks: Number(d.active_blocks ?? d.active_fitness_blocks ?? 0),
  pending_verifications: Number(d.pending_verifications ?? d.awaiting_verification ?? 0),
  policy_ack: { campaigns: 0, acknowledged: 0, targeted: 0, pct: null, ...(d.policy_ack ?? {}) },
  certificates_expiring_90: Number(d.certificates_expiring_90 ?? 0),
  open_findings: Number(d.open_findings ?? 0),
  by_department: (d.departments ?? []).map((r: Be) => ({
    department_id: s(r.department_id),
    department: s(r.department ?? '—'),
    compliant: Number(r.compliant ?? 0),
    expiring: Number(r.expiring ?? 0),
    in_grace: Number(r.in_grace ?? 0),
    non_compliant: Number(r.non_compliant ?? 0),
  })),
  expiring_soon: (d.expiring_soon ?? []).map(fromBeCredential),
});

export const fromBeRequirement = (r: Be): ComplianceRequirement => ({
  id: r.id,
  name: s(r.name),
  kind: r.ui_kind ?? (r.kind === 'document_type' ? 'document' : r.kind === 'training' ? 'training' : 'credential'),
  type_key: s(r.type_key),
  type_label: s(r.type_label),
  applies_to: {
    cadres: r.applies_to?.cadres ?? [],
    designation_ids: r.applies_to?.designation_ids ?? [],
    department_ids: r.applies_to?.department_ids ?? [],
    employment_types: r.applies_to?.employment_types ?? [],
  },
  applies_to_label: s(r.applies_to_label),
  blocking: !!r.blocking,
  grace_days: Number(r.grace_days ?? 0),
  validity_rule: s(r.validity_rule),
  version: Number(r.version ?? 1),
  effective_from: s(r.effective_from),
  applicable_count: Number(r.applicable_count ?? 0),
  compliant_count: Number(r.compliant_count ?? 0),
});

export const toBeRequirementKind = (k: string) => (k === 'document' ? 'document_type' : k === 'training' ? 'training' : 'credential_type');

export const fromBeSignature = (r: Be): SignatureRequest => ({
  id: r.id,
  title: s(r.title),
  document_id: r.document_id ?? null,
  version_no: Number(r.version_no ?? 1),
  kind: r.mode === 'ack' ? 'ack' : 'sign',
  mode: r.routing === 'parallel' ? 'parallel' : 'sequential',
  signers: (r.signers ?? []).map((x: Be) => ({
    employee_id: s(x.employee_id),
    employee: toRef(x.employee),
    order: Number(x.order ?? 1),
    role: x.role === 'countersigner' ? 'countersigner' : x.role === 'acknowledger' ? 'acknowledger' : 'signer',
    status: x.status,
    acted_at: x.acted_at ?? x.signed_at ?? null,
    decline_reason: x.decline_reason ?? null,
  })),
  state: r.state,
  deadline: s(r.deadline),
  created_by_name: s(r.created_by_name),
  created_at: s(r.created_at),
  doc_hash: s(r.doc_hash),
  events: (r.events ?? []).map((e: Be) => ({ at: s(e.at), action: s(e.action), by_name: s(e.by_name), note: e.note ?? null })),
  my_action: r.my_action ?? null,
});

export const fromBeCampaign = (c: Be): AckCampaign => ({
  id: c.id,
  title: s(c.title),
  document_title: s(c.document_title),
  version: s(c.version),
  target_label: s(c.target_label),
  due_date: s(c.due_date),
  status: c.status === 'active' ? 'active' : 'closed',
  created_by_name: s(c.created_by_name),
  created_at: s(c.created_at),
  targeted: Number(c.targeted ?? c.total ?? 0),
  acknowledged: Number(c.acknowledged ?? 0),
  pct: c.pct ?? null,
  my_acknowledged: !!c.my_acknowledged,
  i_am_targeted: !!c.i_am_targeted,
});

export const fromBeCampaignStatus = (c: Be): AckCampaignStatus => ({
  ...fromBeCampaign(c),
  outstanding: (c.outstanding ?? []).map((e: Be) => ({ ...toRef(e)!, reminded_at: e.reminded_at ?? null })),
  done: (c.done ?? []).map((e: Be) => ({ ...toRef(e)!, acknowledged_at: s(e.acknowledged_at), version_acked: s(e.version_acked) })),
});

/** Frontend pack scopes → backend audit-pack sections. */
const SCOPE_SECTIONS: Record<string, string[]> = {
  credential_register: ['credentials'],
  credential_evidence: ['credentials'],
  training_records: ['trainings'],
  mandatory_documents: ['documents', 'compliance_status'],
  acknowledgements: ['acknowledgements'],
  duty_rosters: ['staff'],
  hr_policies: ['staff'],
  fitness_blocks: ['fitness_blocks'],
};
const SECTION_SCOPE: Record<string, string> = {
  credentials: 'credential_register',
  trainings: 'training_records',
  documents: 'mandatory_documents',
  compliance_status: 'mandatory_documents',
  acknowledgements: 'acknowledgements',
  staff: 'hr_policies',
  fitness_blocks: 'fitness_blocks',
};
export const toBeSections = (scope: string[]) => [...new Set(scope.flatMap((x) => SCOPE_SECTIONS[x] ?? []))];

export const fromBePack = (p: Be): AuditPack => ({
  id: p.id,
  name: s(p.name),
  standard: p.standard === 'JCI' ? 'JCI' : p.standard === 'NABH' ? 'NABH' : 'Internal',
  facility_id: s(p.facility_id),
  facility_name: s(p.facility_name),
  department_id: p.department_id ?? null,
  department_name: p.department_name ?? null,
  as_of: s(p.as_of),
  scope: [...new Set<string>((p.sections ?? []).map((x: string) => SECTION_SCOPE[x]).filter(Boolean))],
  status: p.ui_status ?? (p.status === 'completed' ? 'ready' : p.status === 'failed' ? 'failed' : 'compiling'),
  progress: Number(p.progress ?? 0),
  created_by_name: s(p.created_by_name),
  created_at: s(p.created_at),
  files: (p.manifest ?? []).map((f: Be) => ({ name: s(f.name), records: Number(f.records ?? 0), description: s(f.description) })),
});

const FREQS = ['monthly', 'quarterly', 'half_yearly', 'annual'];
export const fromBeIsoItem = (i: Be): IsoItem => ({
  id: i.id,
  title: s(i.title),
  standard: s(i.standard),
  control_ref: s(i.control_ref),
  owner_id: s(i.owner_id),
  owner: toRef(i.owner),
  status: i.ui_status ?? 'in_progress',
  review_frequency: (FREQS.includes(i.review_frequency) ? i.review_frequency : 'annual') as IsoItem['review_frequency'],
  next_review_date: s(i.next_review_date),
  days_to_review: i.days_to_review ?? null,
  evidence: (i.evidence ?? []).map((e: Be) => ({ id: s(e.id), file_name: s(e.file_name ?? e.filename), uploaded_at: s(e.uploaded_at), uploaded_by_name: s(e.uploaded_by_name), note: e.note ?? null })),
});

export const fromBeCertificate = (c: Be): IsoCertificate => ({
  id: c.id,
  title: s(c.title),
  standard: s(c.standard),
  issuer: s(c.issuer),
  certificate_no: s(c.certificate_no),
  issue_date: s(c.issue_date),
  expiry_date: s(c.expiry_date),
  scope: s(c.scope),
  file_ref: c.file_ref ?? null,
  status: c.status === 'valid' ? 'active' : c.status === 'expiring' ? 'expiring' : 'expired',
  days_to_expiry: c.days_to_expiry ?? null,
});

export const fromBeFinding = (f: Be): IsoFinding => ({
  id: f.id,
  source: s(f.source).replace(/_/g, ' '),
  severity: f.severity,
  description: s(f.description || f.title),
  item_id: f.item_id ?? null,
  item_label: f.item_label ?? null,
  owner_id: s(f.owner_id),
  owner: toRef(f.owner),
  due_date: s(f.due_date),
  remediation: f.remediation ?? null,
  evidence_ref: f.evidence_ref ?? null,
  closure_status: f.closure_status ?? f.status,
  closed_at: f.closed_at ?? null,
  closed_by_name: f.closed_by_name ?? null,
  overdue: !!f.overdue,
});

/** Build multipart form data, skipping empty values. */
export function formData(fields: Record<string, string | number | boolean | File | null | undefined>): FormData {
  const fd = new FormData();
  Object.entries(fields).forEach(([k, v]) => {
    if (v === undefined || v === null || v === '') return;
    fd.append(k, v instanceof File ? v : String(v));
  });
  return fd;
}

/** End of the local day `hours` from now as YYYY-MM-DD (override validity is day-granular on the backend). */
export function untilDate(hours: number): string {
  const d = new Date(Date.now() + hours * 3_600_000);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}
