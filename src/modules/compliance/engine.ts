/**
 * Compliance engine for the mock backend: collections, seed data and the derivation
 * rules (credential status, compliance state, fitness-to-work blocks). Used by
 * compliance/mock.ts and by reports/mock.ts (dashboards read compliance status).
 * Status values are DERIVED here — never hand-set by the UI.
 */
import { db, newId, nowIso } from '@/lib/mock/db';
import { col, empById, empRef, inScope, type Ctx, type Emp } from '@/lib/mock/shared';
import type {
  ChecklistItem,
  ComplianceDocument,
  ComplianceState,
  Credential,
  CredentialStatus,
  CredentialType,
  DocumentType,
  FitnessBlock,
  HistoryEntry,
  IssuingAuthority,
  PendingRenewal,
  RequirementAppliesTo,
  VerificationState,
} from './types';

const DAY = 86_400_000;
export const isoDate = (offsetDays: number) => new Date(Date.now() + offsetDays * DAY).toISOString().slice(0, 10);
export const isoTs = (offsetDays: number) => new Date(Date.now() + offsetDays * DAY).toISOString();

/** Whole days from today (UTC) to a business date; a date is valid THROUGH end of that day. */
export function daysTo(date?: string | null): number | null {
  if (!date) return null;
  const d = Date.parse(date.slice(0, 10) + 'T00:00:00Z');
  if (Number.isNaN(d)) return null;
  const t = new Date();
  const today = Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), t.getUTCDate());
  return Math.round((d - today) / DAY);
}

export function hash(s: string) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h);
}

export const fakeHash = (s: string) => `sha256:${hash(s).toString(16).padStart(8, '0')}${hash(s + 'x').toString(16).padStart(8, '0')}…`;

export const empName = (id?: string | null) => (id ? empById(id)?.full_name ?? id : 'System');

export const EXPIRING_WINDOW_DAYS = 60;

/* ------------------------------------------------------------------ */
/* Reference data                                                      */
/* ------------------------------------------------------------------ */

export const AUTHORITIES: IssuingAuthority[] = [
  { id: 'auth_kmc', name: 'Karnataka Medical Council', type: 'statutory_council', jurisdiction: 'Karnataka', verification_method: 'Online registry lookup', contact: 'registrar@kmc.example' },
  { id: 'auth_knc', name: 'Karnataka State Nursing Council', type: 'statutory_council', jurisdiction: 'Karnataka', verification_method: 'Online registry lookup', contact: 'verify@ksnc.example' },
  { id: 'auth_kspc', name: 'Karnataka State Pharmacy Council', type: 'statutory_council', jurisdiction: 'Karnataka', verification_method: 'Written attestation', contact: 'office@kspc.example' },
  { id: 'auth_aha', name: 'American Heart Association (Authorised Training Centre)', type: 'training_body', jurisdiction: 'International', verification_method: 'eCard verification' },
  { id: 'auth_iap', name: 'Indian Academy of Pediatrics', type: 'professional_body', jurisdiction: 'India', verification_method: 'Certificate check' },
  { id: 'auth_aerb', name: 'Atomic Energy Regulatory Board', type: 'regulator', jurisdiction: 'India', verification_method: 'eLORA portal lookup' },
  { id: 'auth_internal', name: 'City General Hospital — Learning & Development', type: 'internal', jurisdiction: 'Organisation', verification_method: 'LMS completion record' },
];

export const CRED_TYPES: CredentialType[] = [
  { key: 'medical_council', label: 'Medical Council Registration', primary_source_required: true, default_authority_id: 'auth_kmc' },
  { key: 'nursing_council', label: 'Nursing Council Registration', primary_source_required: true, default_authority_id: 'auth_knc' },
  { key: 'pharmacy_council', label: 'Pharmacy Council Registration', primary_source_required: true, default_authority_id: 'auth_kspc' },
  { key: 'bls', label: 'BLS Certification', primary_source_required: false, default_authority_id: 'auth_aha' },
  { key: 'acls', label: 'ACLS Certification', primary_source_required: false, default_authority_id: 'auth_aha' },
  { key: 'nrp', label: 'Neonatal Resuscitation (NRP)', primary_source_required: false, default_authority_id: 'auth_iap' },
  { key: 'infection_control', label: 'Infection Control Training', primary_source_required: false, default_authority_id: 'auth_internal' },
  { key: 'radiation_safety', label: 'AERB Radiation Safety', primary_source_required: true, default_authority_id: 'auth_aerb' },
  { key: 'lab_safety', label: 'Lab Safety & Biomedical Waste', primary_source_required: false, default_authority_id: 'auth_internal' },
  { key: 'fire_safety', label: 'Fire & Life Safety Training', primary_source_required: false, default_authority_id: 'auth_internal' },
];

export const DOC_TYPES: DocumentType[] = [
  { id: 'dt_id', name: 'Identity proof', category: 'identity', sensitive: true, signing: 'none', has_expiry: false },
  { id: 'dt_contract', name: 'Employment contract', category: 'contract', sensitive: false, signing: 'sign', has_expiry: false },
  { id: 'dt_offer', name: 'Offer letter', category: 'contract', sensitive: false, signing: 'sign', has_expiry: false },
  { id: 'dt_qual', name: 'Qualification certificate', category: 'qualification', sensitive: false, signing: 'none', has_expiry: false },
  { id: 'dt_medfit', name: 'Medical fitness certificate', category: 'health', sensitive: true, signing: 'none', has_expiry: true },
  { id: 'dt_immun', name: 'Immunisation record (Hep B)', category: 'health', sensitive: true, signing: 'none', has_expiry: true },
  { id: 'dt_disc', name: 'Disciplinary letter', category: 'disciplinary', sensitive: true, signing: 'ack', has_expiry: false },
  { id: 'dt_exp', name: 'Experience / relieving letter', category: 'qualification', sensitive: false, signing: 'none', has_expiry: false },
  { id: 'dt_licence', name: 'Licence copy', category: 'licence', sensitive: false, signing: 'none', has_expiry: true },
  { id: 'dt_policy', name: 'Policy acknowledgement', category: 'policy', sensitive: false, signing: 'ack', has_expiry: false },
  { id: 'dt_pf', name: 'PF nomination (Form 2)', category: 'statutory', sensitive: false, signing: 'sign', has_expiry: false },
];

export const credType = (k: string) => CRED_TYPES.find((t) => t.key === k);
export const docType = (id: string) => DOC_TYPES.find((t) => t.id === id);
export const authority = (id: string) => AUTHORITIES.find((a) => a.id === id);

/* ------------------------------------------------------------------ */
/* Stored record shapes                                                */
/* ------------------------------------------------------------------ */

export interface RequirementRec {
  id: string;
  name: string;
  kind: 'credential' | 'document' | 'training';
  type_key: string;
  applies_to: RequirementAppliesTo;
  blocking: boolean;
  grace_days: number;
  validity_rule: string;
  version: number;
  effective_from: string;
}

export interface CredRec {
  id: string;
  employee_id: string;
  cred_type: string;
  number: string;
  authority_id: string;
  issue_date: string;
  expiry_date: string;
  verification_status: VerificationState;
  primary_source_required: boolean;
  primary_source_confirmed: boolean;
  primary_source_note?: string | null;
  submitted_by: string;
  submitted_at: string;
  verified_by?: string | null;
  verified_at?: string | null;
  verification_method?: string | null;
  verification_notes?: string | null;
  reject_reason?: string | null;
  evidence_file_name?: string | null;
  pending_renewal?: PendingRenewal | null;
  history: HistoryEntry[];
}

export interface VerRec {
  id: string;
  version_no: number;
  file_name: string;
  size_kb: number;
  hash: string;
  uploaded_by: string;
  uploaded_at: string;
  signed: boolean;
  note?: string | null;
}

export interface DocRec {
  id: string;
  owner_employee_id: string;
  type_id: string;
  title: string;
  status: 'pending_verification' | 'verified' | 'rejected' | 'active';
  issue_date?: string | null;
  expiry_date?: string | null;
  reference_no?: string | null;
  tags: string[];
  versions: VerRec[];
  uploaded_by: string;
  uploaded_at: string;
  verified_by?: string | null;
  verified_at?: string | null;
  reject_reason?: string | null;
  history: HistoryEntry[];
}

export interface BlockRec {
  id: string;
  employee_id: string;
  requirement_id: string;
  credential_id?: string | null;
  reason: string;
  scope: string[];
  raised_at: string;
  cleared_at?: string | null;
  cleared_reason?: string | null;
  override_by?: string | null;
  override_reason?: string | null;
  override_until?: string | null;
}

/* ------------------------------------------------------------------ */
/* Seeds                                                               */
/* ------------------------------------------------------------------ */

const ALL_CLINICAL = ['doctor', 'nurse', 'technician'];

function seedRequirements(): RequirementRec[] {
  const r = (id: string, name: string, kind: RequirementRec['kind'], type_key: string, applies_to: RequirementAppliesTo, blocking: boolean, grace_days: number, validity_rule: string): RequirementRec => ({
    id,
    name,
    kind,
    type_key,
    applies_to,
    blocking,
    grace_days,
    validity_rule,
    version: 1,
    effective_from: '2026-01-01',
  });
  return [
    r('req_mc', 'Medical council registration', 'credential', 'medical_council', { cadres: ['doctor'] }, true, 0, 'Valid registration; renew per council (5 years)'),
    r('req_nc', 'Nursing council registration', 'credential', 'nursing_council', { cadres: ['nurse'] }, true, 0, 'Valid registration; renew every 5 years'),
    r('req_pc', 'Pharmacy council registration', 'credential', 'pharmacy_council', { designation_ids: ['des_phar'] }, true, 0, 'Valid registration; renew every 5 years'),
    r('req_bls', 'Basic Life Support (BLS)', 'training', 'bls', { cadres: ['doctor', 'nurse'] }, true, 0, 'Re-certify every 2 years'),
    r('req_acls', 'Advanced Cardiac Life Support (ACLS)', 'training', 'acls', { cadres: ['doctor'], department_ids: ['dep_icu', 'dep_er', 'dep_ot'] }, false, 30, 'Re-certify every 2 years'),
    r('req_nrp', 'Neonatal Resuscitation (NRP)', 'training', 'nrp', { department_ids: ['dep_nicu', 'dep_obg'] }, true, 0, 'Re-certify every 2 years'),
    r('req_ic', 'Infection control training', 'training', 'infection_control', { cadres: ALL_CLINICAL }, true, 15, 'Annual refresher'),
    r('req_rad', 'AERB radiation safety', 'credential', 'radiation_safety', { designation_ids: ['des_radt'] }, true, 0, 'Valid AERB certification (5 years)'),
    r('req_lab', 'Lab safety & biomedical waste', 'training', 'lab_safety', { designation_ids: ['des_labt'] }, false, 30, 'Annual refresher'),
    r('req_fire', 'Fire & life safety training', 'training', 'fire_safety', {}, false, 30, 'Annual refresher'),
    r('req_doc_id', 'Identity proof on file', 'document', 'dt_id', {}, false, 0, 'Verified copy on file'),
    r('req_doc_contract', 'Signed employment contract', 'document', 'dt_contract', { employment_types: ['permanent', 'contract', 'intern', 'locum', 'visiting_consultant'] }, false, 0, 'Signed current version'),
    r('req_doc_qual', 'Qualification certificates', 'document', 'dt_qual', { cadres: ALL_CLINICAL }, false, 0, 'Verified copy of highest qualification'),
    r('req_doc_medfit', 'Pre-employment medical fitness', 'document', 'dt_medfit', { cadres: ALL_CLINICAL }, false, 0, 'Fitness certificate within validity (2 years)'),
  ];
}

interface CredOverride {
  expiry?: number;
  verification?: VerificationState;
  submitted_by?: string;
  psv_confirmed?: boolean;
  psv_note?: string;
  reject_reason?: string;
  renewal?: { expiry: number; by: string };
}

const CRED_OVERRIDES: Record<string, CredOverride> = {
  'emp_011:bls': { expiry: -12 },
  'emp_024:acls': { expiry: -5 },
  'emp_008:nursing_council': { expiry: 25 },
  'emp_003:medical_council': { expiry: 52 },
  'emp_013:lab_safety': { expiry: 80 },
  'emp_029:infection_control': { expiry: 12 },
  'emp_021:bls': { expiry: 45 },
  'emp_017:nursing_council': { expiry: 88 },
  'emp_005:bls': { expiry: 70 },
  'emp_026:medical_council': { expiry: 20 },
  'emp_004:infection_control': { expiry: 33 },
  'emp_012:radiation_safety': { expiry: 58 },
  'emp_023:nursing_council': { expiry: 1500, verification: 'pending', submitted_by: 'emp_001', psv_confirmed: false },
  'emp_025:bls': { expiry: 700, verification: 'pending', submitted_by: 'emp_025' },
  'emp_015:nursing_council': { expiry: 18, renewal: { expiry: 1825, by: 'emp_015' } },
  'emp_030:acls': { expiry: 300, verification: 'rejected', reject_reason: 'Certificate number does not match the issuing centre record.' },
  'emp_009:medical_council': { expiry: 1200, verification: 'pending', psv_confirmed: false, psv_note: 'Document reviewed; awaiting Karnataka Medical Council registry confirmation.' },
};

export function appliesTo(a: RequirementAppliesTo, e: Emp) {
  if (a.cadres?.length && !a.cadres.includes(e.cadre)) return false;
  if (a.designation_ids?.length && !a.designation_ids.includes(e.designation_id)) return false;
  if (a.department_ids?.length && !a.department_ids.includes(e.department_id)) return false;
  if (a.employment_types?.length && !a.employment_types.includes(e.employment_type)) return false;
  return true;
}

export function appliesToLabel(a: RequirementAppliesTo) {
  const parts: string[] = [];
  if (a.cadres?.length) parts.push(a.cadres.map((x) => x[0]!.toUpperCase() + x.slice(1) + 's').join(', '));
  if (a.designation_ids?.length) parts.push(a.designation_ids.map((id) => col.designations().find((d) => d.id === id)?.name ?? id).join(', '));
  if (a.department_ids?.length) parts.push('in ' + a.department_ids.map((id) => col.departments().find((d) => d.id === id)?.code ?? id).join('/'));
  if (a.employment_types?.length) parts.push(a.employment_types.map((t) => t.replace(/_/g, ' ')).join(', '));
  return parts.length ? parts.join(' · ') : 'All employees';
}

const activeEmployees = () => col.employees().filter((e) => e.status !== 'exited' && e.status !== 'pre_joining');

function seedCredentials(): CredRec[] {
  const out: CredRec[] = [];
  const reqs = seedRequirements().filter((r) => r.kind !== 'document');
  for (const e of activeEmployees()) {
    for (const r of reqs) {
      if (!appliesTo(r.applies_to, e)) continue;
      const t = credType(r.type_key)!;
      const key = `${e.id}:${t.key}`;
      const o = CRED_OVERRIDES[key] ?? {};
      const expiry = o.expiry ?? 120 + (hash(key) % 800);
      const lifespan = t.primary_source_required ? 1825 : t.key === 'fire_safety' || t.key === 'infection_control' || t.key === 'lab_safety' ? 365 : 730;
      const verification = o.verification ?? 'verified';
      const submittedBy = o.submitted_by ?? (hash(key) % 3 === 0 ? 'emp_010' : e.id);
      const submittedAt = isoTs(expiry - lifespan + 3);
      const verifiedBy = verification === 'verified' ? (submittedBy === 'emp_010' ? 'emp_001' : 'emp_010') : verification === 'rejected' ? 'emp_010' : null;
      const rec: CredRec = {
        id: `cred_${e.id.slice(4)}_${t.key}`,
        employee_id: e.id,
        cred_type: t.key,
        number: `${t.key.slice(0, 3).toUpperCase()}-${(100000 + (hash(key) % 899999)).toString()}`,
        authority_id: t.default_authority_id ?? 'auth_internal',
        issue_date: isoDate(expiry - lifespan),
        expiry_date: isoDate(expiry),
        verification_status: verification,
        primary_source_required: t.primary_source_required,
        primary_source_confirmed: t.primary_source_required ? o.psv_confirmed ?? verification === 'verified' : false,
        primary_source_note: o.psv_note ?? (t.primary_source_required && verification === 'verified' ? `Confirmed on ${authority(t.default_authority_id ?? '')?.name ?? 'authority'} registry` : null),
        submitted_by: submittedBy,
        submitted_at: submittedAt,
        verified_by: verifiedBy,
        verified_at: verifiedBy ? isoTs(expiry - lifespan + 5) : null,
        verification_method: verification === 'verified' ? (t.primary_source_required ? 'primary_source' : 'document_review') : null,
        verification_notes: verification === 'verified' ? 'Original sighted; details match.' : null,
        reject_reason: o.reject_reason ?? null,
        evidence_file_name: `${t.key}_${e.employee_code}.pdf`,
        pending_renewal: o.renewal
          ? { number: `${t.key.slice(0, 3).toUpperCase()}-R${hash(key) % 99999}`, issue_date: isoDate(-2), expiry_date: isoDate(o.renewal.expiry), evidence_file_name: `${t.key}_${e.employee_code}_renewal.pdf`, submitted_by: o.renewal.by, submitted_by_name: empName(o.renewal.by), submitted_at: isoTs(-2) }
          : null,
        history: [{ at: submittedAt, action: 'Captured', by_name: empName(submittedBy) }],
      };
      if (verifiedBy && rec.verified_at) rec.history.unshift({ at: rec.verified_at, action: verification === 'verified' ? 'Verified' : 'Rejected', by_name: empName(verifiedBy), note: rec.reject_reason ?? rec.verification_notes });
      if (rec.pending_renewal) rec.history.unshift({ at: rec.pending_renewal.submitted_at, action: 'Renewal submitted', by_name: rec.pending_renewal.submitted_by_name });
      out.push(rec);
    }
  }
  return out;
}

function seedDocuments(): DocRec[] {
  const out: DocRec[] = [];
  const mk = (e: Emp, type_id: string, title: string, opts: Omit<Partial<DocRec>, 'versions'> & { signed?: boolean; versions?: number; uploadedOffset?: number } = {}) => {
    const up = opts.uploadedOffset ?? -(200 + (hash(e.id + type_id) % 900));
    const uploader = opts.uploaded_by ?? (hash(e.id + type_id) % 2 ? 'emp_010' : e.id);
    const nVers = opts.versions ?? 1;
    const versions: VerRec[] = Array.from({ length: nVers }, (_, i) => {
      const at = isoTs(up + i * 30);
      const fname = `${type_id.replace('dt_', '')}_${e.employee_code}${i ? `_v${i + 1}` : ''}.pdf`;
      return { id: `ver_${e.id.slice(4)}_${type_id}_${i + 1}`, version_no: i + 1, file_name: fname, size_kb: 120 + (hash(fname) % 900), hash: fakeHash(fname), uploaded_by: uploader, uploaded_at: at, signed: !!opts.signed && i === nVers - 1, note: i ? 'Updated copy' : null };
    }).reverse();
    const status = opts.status ?? (docType(type_id)?.signing === 'sign' ? 'active' : 'verified');
    const verifier = status === 'verified' || status === 'rejected' ? (uploader === 'emp_010' ? 'emp_001' : 'emp_010') : null;
    out.push({
      id: `doc_${e.id.slice(4)}_${type_id.replace('dt_', '')}`,
      owner_employee_id: e.id,
      type_id,
      title,
      status,
      issue_date: opts.issue_date ?? isoDate(up - 2),
      expiry_date: opts.expiry_date ?? null,
      reference_no: opts.reference_no ?? null,
      tags: opts.tags ?? [],
      versions,
      uploaded_by: uploader,
      uploaded_at: versions[0]!.uploaded_at,
      verified_by: verifier,
      verified_at: verifier ? isoTs(up + 2) : null,
      reject_reason: opts.reject_reason ?? null,
      history: [
        ...(verifier ? [{ at: isoTs(up + 2), action: status === 'rejected' ? 'Rejected' : 'Verified', by_name: empName(verifier), note: opts.reject_reason ?? null }] : []),
        { at: versions[versions.length - 1]!.uploaded_at, action: 'Uploaded', by_name: empName(uploader) },
      ],
    });
  };
  const clinical = (e: Emp) => ALL_CLINICAL.includes(e.cadre);
  for (const e of activeEmployees()) {
    if (e.id === 'emp_017') mk(e, 'dt_id', 'Aadhaar card', { status: 'rejected', reject_reason: 'Scan is unreadable — please upload a clearer copy.', uploaded_by: e.id, reference_no: e.national_id_masked });
    else mk(e, 'dt_id', 'Aadhaar card', { reference_no: e.national_id_masked });
    if (e.id !== 'emp_025' && e.employment_type !== 'outsourced') mk(e, 'dt_contract', `Employment contract — ${e.employee_code}`, { signed: true, versions: hash(e.id) % 4 === 0 ? 2 : 1, tags: ['signed'] });
    if (clinical(e)) {
      if (e.id === 'emp_008') mk(e, 'dt_qual', 'B.Sc Nursing degree certificate', { status: 'pending_verification', uploaded_by: e.id, uploadedOffset: -3 });
      else mk(e, 'dt_qual', e.cadre === 'doctor' ? 'MBBS / MD degree certificate' : e.cadre === 'nurse' ? 'B.Sc / GNM Nursing certificate' : 'Diploma in Medical Lab / Radiology Technology');
      if (e.id === 'emp_015') mk(e, 'dt_medfit', 'Pre-employment medical fitness', { status: 'pending_verification', uploaded_by: e.id, uploadedOffset: -6, expiry_date: isoDate(720) });
      else if (e.id !== 'emp_021') mk(e, 'dt_medfit', 'Pre-employment medical fitness', { expiry_date: isoDate(e.id === 'emp_029' ? 40 : 200 + (hash(e.id) % 400)) });
      mk(e, 'dt_immun', 'Hepatitis B immunisation record', { expiry_date: isoDate(300 + (hash(e.id + 'hb') % 900)) });
    }
    if (hash(e.id) % 3 === 0) mk(e, 'dt_exp', 'Relieving letter — previous employer');
    if (e.employment_type !== 'outsourced') mk(e, 'dt_pf', 'PF nomination (Form 2)', { signed: true });
  }
  const e22 = empById('emp_022');
  if (e22) mk(e22, 'dt_disc', 'Written warning — unauthorised absence', { status: 'active', signed: true, uploaded_by: 'emp_001', uploadedOffset: -40, tags: ['disciplinary'] });
  return out;
}

/* ------------------------------------------------------------------ */
/* Collections                                                          */
/* ------------------------------------------------------------------ */

export const cc = {
  requirements: () => db.collection<RequirementRec>('compliance_requirements', seedRequirements),
  credentials: () => db.collection<CredRec>('compliance_credentials', seedCredentials),
  documents: () => db.collection<DocRec>('compliance_documents', seedDocuments),
  blocks: () => db.collection<BlockRec>('compliance_fitness_blocks', () => []),
};

/* ------------------------------------------------------------------ */
/* Derivation                                                          */
/* ------------------------------------------------------------------ */

export function requirementForCred(e: Emp | undefined, cred_type: string) {
  if (!e) return undefined;
  return cc.requirements().find((r) => r.kind !== 'document' && r.type_key === cred_type && appliesTo(r.applies_to, e));
}

export function credStatus(rec: CredRec): CredentialStatus {
  if (rec.verification_status === 'rejected') return 'rejected';
  if (rec.verification_status === 'pending') return 'captured';
  if (rec.primary_source_required && !rec.primary_source_confirmed) return 'captured';
  const d = daysTo(rec.expiry_date);
  if (d === null) return 'captured';
  if (d < 0) {
    const req = requirementForCred(empById(rec.employee_id), rec.cred_type);
    if (req?.blocking && -d > req.grace_days) return 'restricted';
    return 'expired';
  }
  if (d <= EXPIRING_WINDOW_DAYS) return 'expiring';
  return 'active';
}

/** Has the viewer the extra grant for sensitive (health/disciplinary/identity) contents? */
export function hasSensitiveGrant(c: Ctx) {
  return c.can('documents.sensitive.view') || c.role === 'hr_manager';
}

export function credDto(c: Ctx | null, rec: CredRec): Credential {
  const e = empById(rec.employee_id);
  const req = requirementForCred(e, rec.cred_type);
  const t = credType(rec.cred_type);
  const isSelf = !!c && c.employee.id === rec.employee_id;
  const pendingSomething = rec.verification_status === 'pending' || !!rec.pending_renewal || (rec.primary_source_required && !rec.primary_source_confirmed && rec.verification_status !== 'rejected');
  const lastSubmitter = rec.pending_renewal?.submitted_by ?? rec.submitted_by;
  return {
    id: rec.id,
    employee_id: rec.employee_id,
    employee: empRef(rec.employee_id),
    cred_type: rec.cred_type,
    cred_type_label: t?.label ?? rec.cred_type,
    number: rec.number,
    authority_id: rec.authority_id,
    authority_name: authority(rec.authority_id)?.name ?? rec.authority_id,
    issue_date: rec.issue_date,
    expiry_date: rec.expiry_date,
    status: credStatus(rec),
    verification_status: rec.verification_status,
    primary_source_required: rec.primary_source_required,
    primary_source_confirmed: rec.primary_source_confirmed,
    primary_source_note: rec.primary_source_note ?? null,
    submitted_by: rec.submitted_by,
    submitted_by_name: empName(rec.submitted_by),
    submitted_at: rec.submitted_at,
    verified_by_name: rec.verified_by ? empName(rec.verified_by) : null,
    verified_at: rec.verified_at ?? null,
    verification_method: rec.verification_method ?? null,
    verification_notes: rec.verification_notes ?? null,
    reject_reason: rec.reject_reason ?? null,
    evidence_file_name: rec.evidence_file_name ?? null,
    pending_renewal: rec.pending_renewal ?? null,
    days_to_expiry: daysTo(rec.expiry_date),
    blocking: !!req?.blocking,
    grace_days: req?.grace_days ?? 0,
    history: rec.history,
    can_verify: !!c && c.can('documents.verify') && pendingSomething && lastSubmitter !== c.employee.id && !isSelf,
    can_renew: !!c && ((isSelf && c.can('self.documents.upload')) || (c.can('documents.manage') && inScope(c, e))),
  };
}

export function docStatus(rec: DocRec): ComplianceDocument['status'] {
  const d = daysTo(rec.expiry_date);
  if (d !== null && d < 0 && rec.status !== 'rejected') return 'expired';
  return rec.status;
}

export function scanState(v: VerRec): 'pending' | 'clean' | 'quarantined' {
  if (/eicar|virus|malware/i.test(v.file_name)) return 'quarantined';
  return Date.now() - Date.parse(v.uploaded_at) < 4000 ? 'pending' : 'clean';
}

export function canSeeContent(c: Ctx, rec: DocRec) {
  if (c.employee.id === rec.owner_employee_id) return true;
  if (!c.can('documents.view')) return false;
  if (!inScope(c, empById(rec.owner_employee_id))) return false;
  if (docType(rec.type_id)?.sensitive && !hasSensitiveGrant(c)) return false;
  return true;
}

export function docDto(c: Ctx, rec: DocRec, withVersions = false): ComplianceDocument {
  const e = empById(rec.owner_employee_id);
  const t = docType(rec.type_id);
  const visible = canSeeContent(c, rec);
  const isSelf = c.employee.id === rec.owner_employee_id;
  const sealed = rec.versions[0]?.signed ?? false;
  return {
    id: rec.id,
    owner_employee_id: rec.owner_employee_id,
    owner: empRef(rec.owner_employee_id),
    type_id: rec.type_id,
    type_name: t?.name ?? rec.type_id,
    category: t?.category ?? 'other',
    sensitive: !!t?.sensitive,
    locked: !visible,
    facility_id: e?.facility_id ?? '',
    department_id: e?.department_id ?? '',
    title: visible ? rec.title : `${t?.name ?? 'Document'} (restricted)`,
    status: docStatus(rec),
    issue_date: rec.issue_date ?? null,
    expiry_date: rec.expiry_date ?? null,
    days_to_expiry: daysTo(rec.expiry_date),
    reference_no: visible ? rec.reference_no ?? null : rec.reference_no ? '••••' : null,
    tags: rec.tags,
    current_version_no: rec.versions[0]?.version_no ?? 1,
    sealed,
    uploaded_by: rec.uploaded_by,
    uploaded_by_name: empName(rec.uploaded_by),
    uploaded_at: rec.uploaded_at,
    verified_by_name: rec.verified_by ? empName(rec.verified_by) : null,
    verified_at: rec.verified_at ?? null,
    reject_reason: rec.reject_reason ?? null,
    versions: withVersions && visible
      ? rec.versions.map((v) => ({ id: v.id, version_no: v.version_no, file_name: v.file_name, size_kb: v.size_kb, hash: v.hash, uploaded_by_name: empName(v.uploaded_by), uploaded_at: v.uploaded_at, signed: v.signed, virus_scan: scanState(v), note: v.note ?? null }))
      : undefined,
    history: withVersions ? rec.history : undefined,
    can_verify: c.can('documents.verify') && rec.status === 'pending_verification' && rec.uploaded_by !== c.employee.id && !isSelf && visible,
    can_add_version: visible && ((isSelf && c.can('self.documents.upload')) || (c.can('documents.manage') && inScope(c, e))),
  };
}

/* ------------------------------------------------------------------ */
/* Compliance evaluation                                               */
/* ------------------------------------------------------------------ */

const STATE_RANK: Record<ComplianceState, number> = { compliant: 0, expiring: 1, in_grace: 2, non_compliant: 3 };

export function evaluateEmployee(e: Emp): ChecklistItem[] {
  const creds = cc.credentials().filter((x) => x.employee_id === e.id);
  const docs = cc.documents().filter((x) => x.owner_employee_id === e.id);
  return cc
    .requirements()
    .filter((r) => appliesTo(r.applies_to, e))
    .map<ChecklistItem>((r) => {
      if (r.kind === 'document') {
        const d = docs.filter((x) => x.type_id === r.type_key).sort((a, b) => b.uploaded_at.localeCompare(a.uploaded_at))[0];
        if (!d) return { requirement_id: r.id, name: r.name, kind: 'document', blocking: r.blocking, state: 'non_compliant', detail: 'Missing — not yet uploaded', document_id: null };
        const st = docStatus(d);
        const days = daysTo(d.expiry_date);
        if (st === 'rejected') return { requirement_id: r.id, name: r.name, kind: 'document', blocking: r.blocking, state: 'non_compliant', detail: `Rejected — ${d.reject_reason ?? 're-upload required'}`, document_id: d.id };
        if (st === 'pending_verification') return { requirement_id: r.id, name: r.name, kind: 'document', blocking: r.blocking, state: 'non_compliant', detail: 'Uploaded — pending verification', document_id: d.id };
        if (st === 'expired') return { requirement_id: r.id, name: r.name, kind: 'document', blocking: r.blocking, state: 'non_compliant', detail: `Expired ${Math.abs(days ?? 0)} day(s) ago`, document_id: d.id };
        if (days !== null && days <= EXPIRING_WINDOW_DAYS) return { requirement_id: r.id, name: r.name, kind: 'document', blocking: r.blocking, state: 'expiring', detail: `Expires in ${days} day(s)`, document_id: d.id };
        return { requirement_id: r.id, name: r.name, kind: 'document', blocking: r.blocking, state: 'compliant', detail: d.expiry_date ? `On file, valid until ${d.expiry_date}` : 'On file', document_id: d.id };
      }
      const cr = creds.find((x) => x.cred_type === r.type_key);
      const base = { requirement_id: r.id, name: r.name, kind: 'credential' as const, blocking: r.blocking, credential_id: cr?.id ?? null };
      if (!cr) return { ...base, state: 'non_compliant', detail: 'Missing — not yet captured' };
      const st = credStatus(cr);
      const days = daysTo(cr.expiry_date) ?? 0;
      switch (st) {
        case 'active':
          return { ...base, state: 'compliant', detail: `Valid until ${cr.expiry_date}` };
        case 'expiring':
          return { ...base, state: 'expiring', detail: `Expires in ${days} day(s)${cr.pending_renewal ? ' — renewal pending verification' : ''}` };
        case 'expired':
          return { ...base, state: 'in_grace', detail: `Expired ${-days} day(s) ago — in grace (${r.grace_days - -days} day(s) left)` };
        case 'restricted':
          return { ...base, state: 'non_compliant', detail: `Expired ${-days} day(s) ago — ${r.blocking ? 'blocking' : 'non-blocking'}` };
        case 'captured':
          return { ...base, state: 'non_compliant', detail: cr.primary_source_required && !cr.primary_source_confirmed ? 'Pending primary-source verification' : 'Pending verification' };
        default:
          return { ...base, state: 'non_compliant', detail: `Rejected — ${cr.reject_reason ?? 'resubmit'}` };
      }
    });
}

export function overallState(items: ChecklistItem[]): ComplianceState {
  return items.reduce<ComplianceState>((worst, i) => (STATE_RANK[i.state] > STATE_RANK[worst] ? i.state : worst), 'compliant');
}

export function completeness(items: ChecklistItem[]) {
  if (!items.length) return null;
  return Math.round((items.filter((i) => i.state === 'compliant' || i.state === 'expiring').length / items.length) * 100);
}

/**
 * Idempotent fitness-to-work evaluation: raises a block for every blocking credential
 * requirement whose credential is restricted (expired beyond grace), and clears blocks
 * automatically once the credential is active/expiring again (renewal + re-verification).
 */
export function evaluateBlocks() {
  const blocks = cc.blocks();
  const now = nowIso();
  for (const e of activeEmployees()) {
    for (const r of cc.requirements().filter((x) => x.kind !== 'document' && x.blocking && appliesTo(x.applies_to, e))) {
      const cr = cc.credentials().find((x) => x.employee_id === e.id && x.cred_type === r.type_key);
      const st = cr ? credStatus(cr) : null;
      const open = blocks.find((b) => b.employee_id === e.id && b.requirement_id === r.id && !b.cleared_at);
      if (st === 'restricted' && !open) {
        blocks.unshift({
          id: newId('fwb'),
          employee_id: e.id,
          requirement_id: r.id,
          credential_id: cr?.id,
          reason: `${r.name} expired on ${cr?.expiry_date} (blocking requirement, no grace).`,
          scope: ['clinical_rostering', 'clinical_duty_assignment'],
          raised_at: cr ? new Date(Date.parse(cr.expiry_date + 'T00:00:00Z') + DAY * (r.grace_days + 1)).toISOString() : now,
        });
      } else if (open && (st === 'active' || st === 'expiring')) {
        open.cleared_at = now;
        open.cleared_reason = 'Credential renewed and re-verified — cleared automatically.';
      }
    }
  }
  // Time-boxed overrides lapse automatically.
  return blocks;
}

export function blockDto(b: BlockRec): FitnessBlock {
  const r = cc.requirements().find((x) => x.id === b.requirement_id);
  const overrideActive = !!b.override_until && Date.parse(b.override_until) > Date.now() && !b.cleared_at;
  return {
    id: b.id,
    employee_id: b.employee_id,
    employee: empRef(b.employee_id),
    requirement_id: b.requirement_id,
    requirement_name: r?.name ?? b.requirement_id,
    credential_id: b.credential_id ?? null,
    reason: b.reason,
    scope: b.scope,
    raised_at: b.raised_at,
    cleared_at: b.cleared_at ?? null,
    cleared_reason: b.cleared_reason ?? null,
    override_by_name: b.override_by ? empName(b.override_by) : null,
    override_reason: b.override_reason ?? null,
    override_until: b.override_until ?? null,
    state: b.cleared_at ? 'cleared' : overrideActive ? 'overridden' : 'active',
  };
}

/** Summary used by the compliance dashboard and by Reports dashboards. */
export function complianceSummary(c: Ctx, filter: { facility_id?: string; department_id?: string } = {}) {
  evaluateBlocks();
  const emps = activeEmployees().filter((e) => inScope(c, e) && (!filter.facility_id || e.facility_id === filter.facility_id) && (!filter.department_id || e.department_id === filter.department_id));
  const ids = new Set(emps.map((e) => e.id));
  const creds = cc.credentials().filter((x) => ids.has(x.employee_id));
  const credCounts = { active: 0, expiring: 0, expired: 0, in_grace: 0, restricted: 0, captured: 0, rejected: 0, total: creds.length };
  const windows = { d30: 0, d60: 0, d90: 0 };
  for (const cr of creds) {
    const st = credStatus(cr);
    if (st === 'expired') {
      credCounts.expired++;
      credCounts.in_grace++;
    } else if (st === 'restricted') {
      credCounts.expired++;
      credCounts.restricted++;
    } else credCounts[st]++;
    const d = daysTo(cr.expiry_date);
    if (d !== null && d >= 0 && st !== 'rejected') {
      if (d <= 30) windows.d30++;
      if (d <= 60) windows.d60++;
      if (d <= 90) windows.d90++;
    }
  }
  const empStates = { compliant: 0, expiring: 0, in_grace: 0, non_compliant: 0 };
  const byDept: Record<string, { compliant: number; expiring: number; in_grace: number; non_compliant: number }> = {};
  for (const e of emps) {
    const s = overallState(evaluateEmployee(e));
    empStates[s]++;
    byDept[e.department_id] ??= { compliant: 0, expiring: 0, in_grace: 0, non_compliant: 0 };
    byDept[e.department_id]![s]++;
  }
  const activeBlocks = cc.blocks().filter((b) => !b.cleared_at && ids.has(b.employee_id)).length;
  const pending = creds.filter((cr) => cr.verification_status === 'pending' || cr.pending_renewal || (cr.primary_source_required && !cr.primary_source_confirmed && cr.verification_status !== 'rejected')).length +
    cc.documents().filter((d) => ids.has(d.owner_employee_id) && d.status === 'pending_verification').length;
  return {
    employees: emps,
    credCounts,
    windows,
    empStates: { ...empStates, total: emps.length, compliant_pct: emps.length ? Math.round(((empStates.compliant + empStates.expiring) / emps.length) * 100) : null },
    byDept,
    activeBlocks,
    pending,
    expiringSoon: creds
      .filter((cr) => {
        const st = credStatus(cr);
        return st === 'expiring' || st === 'expired' || st === 'restricted';
      })
      .sort((a, b) => a.expiry_date.localeCompare(b.expiry_date)),
  };
}
