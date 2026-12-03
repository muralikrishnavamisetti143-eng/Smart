/** Mock API handlers for module: compliance (base `/compliance`) + per-employee document/credential endpoints. */
import { mock, paginate, textMatch, notFound, badRequest, conflict, forbidden, MockError } from '@/lib/mock/adapter';
import { db, newId, nowIso } from '@/lib/mock/db';
import { audit, col, ctx, empById, empRef, inScope, notify, type Ctx, type Emp } from '@/lib/mock/shared';
import type { MockRequest } from '@/lib/mock/adapter';
import {
  AUTHORITIES,
  CRED_TYPES,
  DOC_TYPES,
  appliesTo,
  appliesToLabel,
  blockDto,
  canSeeContent,
  cc,
  completeness,
  complianceSummary,
  credDto,
  credStatus,
  credType,
  daysTo,
  docDto,
  docStatus,
  docType,
  empName,
  evaluateBlocks,
  evaluateEmployee,
  fakeHash,
  hash,
  isoDate,
  isoTs,
  overallState,
  scanState,
  type CredRec,
  type DocRec,
  type RequirementRec,
} from './engine';
import type { AckCampaign, AuditPack, ComplianceRequirement, HistoryEntry, IsoCertificate, IsoFinding, IsoItem, SignatureRequest, Signer } from './types';

/* ------------------------------------------------------------------ */
/* Local collections (signatures, campaigns, audit packs, ISO)         */
/* ------------------------------------------------------------------ */

interface SigRec {
  id: string;
  title: string;
  document_id?: string | null;
  version_no: number;
  kind: 'sign' | 'ack';
  mode: 'sequential' | 'parallel';
  signers: Omit<Signer, 'employee'>[];
  state: SignatureRequest['state'];
  deadline: string;
  created_by: string;
  created_at: string;
  events: HistoryEntry[];
}

interface CampaignRec {
  id: string;
  title: string;
  document_title: string;
  version: string;
  target: { cadres?: string[]; department_ids?: string[] };
  target_label: string;
  due_date: string;
  status: 'active' | 'closed';
  created_by: string;
  created_at: string;
}

interface AckRec {
  id: string;
  campaign_id: string;
  employee_id: string;
  acknowledged_at: string;
  version_acked: string;
}

interface PackRec {
  id: string;
  name: string;
  standard: AuditPack['standard'];
  facility_id: string;
  department_id?: string | null;
  as_of: string;
  scope: string[];
  created_by: string;
  created_at: string;
}

interface ItemRec extends Omit<IsoItem, 'owner' | 'days_to_review'> {}
interface CertRec extends Omit<IsoCertificate, 'status' | 'days_to_expiry'> {}
interface FindingRec extends Omit<IsoFinding, 'owner' | 'item_label' | 'overdue' | 'closed_by_name'> {
  closed_by?: string | null;
}

const ev = (action: string, by: string, offsetDays = 0, note?: string): HistoryEntry => ({ at: isoTs(offsetDays), action, by_name: empName(by), note: note ?? null });

function seedSignatures(): SigRec[] {
  const s = (id: string, title: string, kind: 'sign' | 'ack', signers: [string, Signer['role'], Signer['status'], number?][], state: SigRec['state'], deadline: number, created: number, extra: Partial<SigRec> = {}): SigRec => ({
    id,
    title,
    document_id: null,
    version_no: 1,
    kind,
    mode: 'sequential',
    signers: signers.map(([employee_id, role, status, acted], i) => ({ employee_id, role, status, order: i + 1, acted_at: acted !== undefined ? isoTs(acted) : null, decline_reason: null })),
    state,
    deadline: isoDate(deadline),
    created_by: 'emp_001',
    created_at: isoTs(created),
    events: [ev('Created', 'emp_001', created), ...(state !== 'draft' ? [ev('Sent', 'emp_001', created)] : [])].reverse(),
    ...extra,
  });
  const declined = s('sig_4', 'Locum engagement terms — Q1 2027', 'sign', [['emp_024', 'signer', 'declined', -2], ['emp_001', 'countersigner', 'pending']], 'declined', 5, -6);
  declined.signers[0]!.decline_reason = 'Clause 4 (notice period) differs from what was agreed.';
  declined.events.unshift(ev('Declined by Nikhil Verma', 'emp_024', -2, declined.signers[0]!.decline_reason));
  const viewed = s('sig_3', 'Confidentiality & patient-data agreement', 'sign', [['emp_003', 'signer', 'viewed'], ['emp_010', 'countersigner', 'pending']], 'viewed', 6, -3);
  viewed.events.unshift(ev('Viewed by Farah Siddiqui', 'emp_003', -1));
  const done = s('sig_2', 'Offer letter — Swathi Gowda (Intern)', 'sign', [['emp_025', 'signer', 'signed', -150], ['emp_001', 'countersigner', 'signed', -149]], 'completed', -140, -155);
  done.events.unshift(ev('Signed by Swathi Gowda', 'emp_025', -150), ev('Countersigned by Ananya Rao', 'emp_001', -149), ev('Completed — evidence sealed', 'emp_001', -149));
  done.events.sort((a, b) => b.at.localeCompare(a.at));
  return [
    s('sig_1', 'Employment contract amendment — Night duty allowance', 'sign', [['emp_008', 'signer', 'pending'], ['emp_001', 'countersigner', 'pending']], 'sent', 7, -1),
    viewed,
    s('sig_5', 'Code of conduct 2026 — Laboratory addendum', 'ack', [['emp_013', 'acknowledger', 'pending']], 'sent', 9, -2),
    s('sig_6', 'Transfer letter — OT to ICU', 'sign', [['emp_029', 'signer', 'pending'], ['emp_002', 'countersigner', 'pending']], 'draft', 14, 0),
    s('sig_7', 'Notice period acceptance', 'sign', [['emp_022', 'signer', 'pending'], ['emp_001', 'countersigner', 'pending']], 'sent', -3, -20),
    s('sig_8', 'Revised ICU duty roster policy', 'ack', [['emp_014', 'acknowledger', 'pending']], 'sent', 10, -1),
    declined,
    done,
  ];
}

function seedCampaigns(): CampaignRec[] {
  return [
    { id: 'ack_1', title: 'Infection Control Policy v3.2', document_title: 'Hospital Infection Control Policy', version: 'v3.2', target: { cadres: ['doctor', 'nurse', 'technician'] }, target_label: 'All clinical staff', due_date: isoDate(10), status: 'active', created_by: 'emp_001', created_at: isoTs(-12) },
    { id: 'ack_2', title: 'Code of Conduct 2026', document_title: 'Employee Code of Conduct', version: '2026.1', target: {}, target_label: 'All employees', due_date: isoDate(4), status: 'active', created_by: 'emp_001', created_at: isoTs(-25) },
    { id: 'ack_3', title: 'Fire Safety SOP v2', document_title: 'Fire Evacuation SOP', version: 'v2.0', target: {}, target_label: 'All employees', due_date: isoDate(-40), status: 'closed', created_by: 'emp_010', created_at: isoTs(-80) },
    { id: 'ack_4', title: 'ICU Visitor & Isolation Protocol', document_title: 'ICU Isolation Protocol', version: 'v1.4', target: { department_ids: ['dep_icu'] }, target_label: 'ICU staff', due_date: isoDate(20), status: 'active', created_by: 'emp_004', created_at: isoTs(-4) },
  ];
}

function seedAcks(): AckRec[] {
  const out: AckRec[] = [];
  const emps = col.employees().filter((e) => e.status !== 'exited');
  for (const cmp of seedCampaigns()) {
    for (const e of emps) {
      if (!appliesTo(cmp.target, e)) continue;
      const h = hash(cmp.id + e.id) % 10;
      const skip =
        (cmp.id === 'ack_1' && (h < 4 || e.id === 'emp_008')) || (cmp.id === 'ack_2' && (h < 2 || ['emp_014', 'emp_013'].includes(e.id))) || (cmp.id === 'ack_4' && (h < 6 || e.id === 'emp_008'));
      if (skip && e.id !== 'emp_003') continue;
      out.push({ id: `ak_${cmp.id}_${e.id}`, campaign_id: cmp.id, employee_id: e.id, acknowledged_at: isoTs(-(h + 1)), version_acked: cmp.version });
    }
  }
  return out;
}

function seedPacks(): PackRec[] {
  return [
    { id: 'pack_1', name: 'NABH surveillance — HRM chapter', standard: 'NABH', facility_id: 'fac_main', department_id: null, as_of: isoDate(-30), scope: ['credential_register', 'training_records', 'duty_rosters', 'hr_policies', 'acknowledgements'], created_by: 'emp_001', created_at: isoTs(-30) },
    { id: 'pack_2', name: 'NICU credential evidence', standard: 'JCI', facility_id: 'fac_north', department_id: 'dep_nicu', as_of: isoDate(-7), scope: ['credential_register', 'credential_evidence', 'training_records'], created_by: 'emp_010', created_at: isoTs(-7) },
  ];
}

function seedItems(): ItemRec[] {
  return [
    { id: 'iso_1', title: 'Competence & training records for clinical staff', standard: 'ISO 9001:2015', control_ref: '7.2', owner_id: 'emp_001', status: 'compliant', review_frequency: 'quarterly', next_review_date: isoDate(40), evidence: [{ id: 'evd_1', file_name: 'training-matrix-Q3.xlsx', uploaded_at: isoTs(-50), uploaded_by_name: 'Ananya Rao', note: 'Q3 training matrix' }] },
    { id: 'iso_2', title: 'Access control to HR records', standard: 'ISO/IEC 27001:2022', control_ref: 'A.5.15', owner_id: 'emp_007', status: 'in_progress', review_frequency: 'half_yearly', next_review_date: isoDate(12), evidence: [] },
    { id: 'iso_3', title: 'Staff credentialing & privileging', standard: 'NABH 5th Ed.', control_ref: 'HRM.7', owner_id: 'emp_001', status: 'compliant', review_frequency: 'annual', next_review_date: isoDate(150), evidence: [{ id: 'evd_2', file_name: 'credential-register-snapshot.pdf', uploaded_at: isoTs(-30), uploaded_by_name: 'Kavya Sharma' }] },
    { id: 'iso_4', title: 'Staff qualifications & education verification', standard: 'JCI 7th Ed.', control_ref: 'SQE.9', owner_id: 'emp_010', status: 'in_progress', review_frequency: 'quarterly', next_review_date: isoDate(-6), evidence: [] },
    { id: 'iso_5', title: 'Hazard identification — sharps & needle-stick', standard: 'ISO 45001:2018', control_ref: '6.1.2', owner_id: 'emp_004', status: 'non_compliant', review_frequency: 'monthly', next_review_date: isoDate(5), evidence: [] },
    { id: 'iso_6', title: 'Pre-employment & periodic health check-ups', standard: 'NABH 5th Ed.', control_ref: 'HRM.10', owner_id: 'emp_001', status: 'compliant', review_frequency: 'annual', next_review_date: isoDate(210), evidence: [] },
  ];
}

function seedCerts(): CertRec[] {
  return [
    { id: 'cert_1', title: 'NABH Accreditation — Hospitals', standard: 'NABH 5th Ed.', issuer: 'National Accreditation Board for Hospitals & Healthcare Providers', certificate_no: 'H-2023-0981', issue_date: isoDate(-700), expiry_date: isoDate(395), scope: 'City General Hospital — all inpatient & outpatient services', file_ref: 'nabh-cert-2023.pdf' },
    { id: 'cert_2', title: 'ISO 9001:2015 Quality Management', standard: 'ISO 9001:2015', issuer: 'Bureau Veritas Certification', certificate_no: 'IND-QMS-55120', issue_date: isoDate(-1025), expiry_date: isoDate(70), scope: 'HR, Administration & Support services', file_ref: 'iso9001.pdf' },
    { id: 'cert_3', title: 'Fire NOC', standard: 'Karnataka Fire & Emergency Services', issuer: 'KSFES', certificate_no: 'FNOC/BLR/2025/7781', issue_date: isoDate(-340), expiry_date: isoDate(25), scope: 'Main hospital building', file_ref: 'fire-noc.pdf' },
    { id: 'cert_4', title: 'AERB Licence — Diagnostic Radiology', standard: 'AERB Safety Code', issuer: 'Atomic Energy Regulatory Board', certificate_no: 'AERB/DR/KA/1182', issue_date: isoDate(-500), expiry_date: isoDate(230), scope: 'Radiology department — 3 X-ray units, 1 CT', file_ref: null },
    { id: 'cert_5', title: 'Biomedical Waste Authorisation', standard: 'BMW Rules 2016', issuer: 'Karnataka State Pollution Control Board', certificate_no: 'KSPCB/BMW/9921', issue_date: isoDate(-1100), expiry_date: isoDate(-10), scope: 'All facilities', file_ref: 'bmw-auth.pdf' },
  ];
}

function seedFindings(): FindingRec[] {
  return [
    { id: 'fnd_1', source: 'NABH mock survey — Oct 2026', severity: 'high', description: '3 nursing staff files without current BLS certificate copy.', item_id: 'iso_3', owner_id: 'emp_004', due_date: isoDate(10), remediation: 'Collect renewed BLS certificates; schedule BLS session for lapsed staff.', evidence_ref: null, closure_status: 'in_progress', closed_at: null },
    { id: 'fnd_2', source: 'Internal audit', severity: 'medium', description: 'HR shared drive accessible to non-HR staff.', item_id: 'iso_2', owner_id: 'emp_007', due_date: isoDate(-4), remediation: null, evidence_ref: null, closure_status: 'open', closed_at: null },
    { id: 'fnd_3', source: 'JCI consultant gap assessment', severity: 'critical', description: 'Primary-source verification not documented for 2 visiting consultants.', item_id: 'iso_4', owner_id: 'emp_010', due_date: isoDate(7), remediation: 'Record PSV with Medical Council; attach registry screenshots.', evidence_ref: null, closure_status: 'open', closed_at: null },
    { id: 'fnd_4', source: 'ISO 9001 surveillance audit', severity: 'low', description: 'Training attendance sheets missing trainer signature.', item_id: 'iso_1', owner_id: 'emp_001', due_date: isoDate(-30), remediation: 'Updated attendance template with trainer sign-off field.', evidence_ref: 'training-sheet-template-v2.pdf', closure_status: 'closed', closed_at: isoTs(-35), closed_by: 'emp_001' },
  ];
}

const lc = {
  signatures: () => db.collection<SigRec>('compliance_signature_requests', seedSignatures),
  campaigns: () => db.collection<CampaignRec>('compliance_ack_campaigns', seedCampaigns),
  acks: () => db.collection<AckRec>('compliance_acknowledgements', seedAcks),
  packs: () => db.collection<PackRec>('compliance_audit_packs', seedPacks),
  items: () => db.collection<ItemRec>('compliance_iso_items', seedItems),
  certs: () => db.collection<CertRec>('compliance_iso_certificates', seedCerts),
  findings: () => db.collection<FindingRec>('compliance_iso_findings', seedFindings),
};

/** Signature/acknowledgement requests awaiting an employee (used by the Reports "My workspace" dashboard). */
export function pendingSignaturesFor(employeeId: string) {
  return lc
    .signatures()
    .filter((r) => ['sent', 'viewed', 'signed'].includes(sigState(r)) && r.signers.some((s) => s.employee_id === employeeId && (s.status === 'pending' || s.status === 'viewed')))
    .map((r) => ({ id: r.id, title: r.title, kind: r.kind, created_at: r.created_at }));
}

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

function employeeOr404(c: Ctx, id: string, perms: string[]): Emp {
  const e = empById(id);
  if (!e) notFound('Employee');
  const isSelf = c.employee.id === id;
  if (!isSelf) {
    c.require(perms);
    if (!inScope(c, e)) notFound('Employee');
  }
  return e;
}

function sigState(r: SigRec): SigRec['state'] {
  if (!['completed', 'declined', 'draft'].includes(r.state) && (daysTo(r.deadline) ?? 0) < 0) return 'expired';
  return r.state;
}

function myAction(c: Ctx, r: SigRec): 'sign' | 'acknowledge' | null {
  const st = sigState(r);
  if (!['sent', 'viewed', 'signed'].includes(st)) return null;
  const me = r.signers.find((s) => s.employee_id === c.employee.id && (s.status === 'pending' || s.status === 'viewed'));
  if (!me) return null;
  if (r.mode === 'sequential' && r.signers.some((s) => s.order < me.order && s.status !== 'signed' && s.status !== 'acknowledged')) return null;
  return r.kind === 'ack' ? 'acknowledge' : 'sign';
}

function sigDto(c: Ctx, r: SigRec): SignatureRequest {
  return {
    id: r.id,
    title: r.title,
    document_id: r.document_id ?? null,
    version_no: r.version_no,
    kind: r.kind,
    mode: r.mode,
    signers: r.signers.map((s) => ({ ...s, employee: empRef(s.employee_id) })),
    state: sigState(r),
    deadline: r.deadline,
    created_by_name: empName(r.created_by),
    created_at: r.created_at,
    doc_hash: fakeHash(r.id + r.version_no),
    events: r.events,
    my_action: myAction(c, r),
  };
}

function campaignTargets(cmp: CampaignRec) {
  return col.employees().filter((e) => e.status !== 'exited' && appliesTo(cmp.target, e));
}

function campaignDto(c: Ctx, cmp: CampaignRec): AckCampaign {
  const targets = campaignTargets(cmp);
  const ids = new Set(targets.map((e) => e.id));
  const acks = lc.acks().filter((a) => a.campaign_id === cmp.id && ids.has(a.employee_id) && a.version_acked === cmp.version);
  return {
    id: cmp.id,
    title: cmp.title,
    document_title: cmp.document_title,
    version: cmp.version,
    target_label: cmp.target_label,
    due_date: cmp.due_date,
    status: cmp.status,
    created_by_name: empName(cmp.created_by),
    created_at: cmp.created_at,
    targeted: targets.length,
    acknowledged: acks.length,
    pct: targets.length ? Math.round((acks.length / targets.length) * 100) : null,
    my_acknowledged: acks.some((a) => a.employee_id === c.employee.id),
    i_am_targeted: ids.has(c.employee.id),
  };
}

const PACK_SECONDS = 6;

function packDto(p: PackRec): AuditPack {
  const elapsed = (Date.now() - Date.parse(p.created_at)) / 1000;
  const progress = Math.min(100, Math.round((elapsed / PACK_SECONDS) * 100));
  const status: AuditPack['status'] = elapsed < 1 ? 'queued' : progress < 100 ? 'compiling' : 'ready';
  const emps = col.employees().filter((e) => e.facility_id === p.facility_id && (!p.department_id || e.department_id === p.department_id) && e.status !== 'exited');
  const ids = new Set(emps.map((e) => e.id));
  const credN = cc.credentials().filter((x) => ids.has(x.employee_id)).length;
  const FILES: Record<string, { name: string; records: number; description: string }> = {
    credential_register: { name: 'credential_register.csv', records: credN, description: 'All credentials with status as of the pack date' },
    credential_evidence: { name: 'credential_evidence.zip', records: credN, description: 'Evidence copies with verification provenance' },
    training_records: { name: 'mandatory_training.csv', records: cc.credentials().filter((x) => ids.has(x.employee_id) && ['bls', 'acls', 'nrp', 'infection_control', 'fire_safety', 'lab_safety'].includes(x.cred_type)).length, description: 'Mandatory training completion & expiry' },
    duty_rosters: { name: 'duty_rosters.pdf', records: 4, description: 'Published duty rosters for the last 4 weeks' },
    hr_policies: { name: 'hr_policies_index.pdf', records: 18, description: 'Current HR policies with version & approval' },
    acknowledgements: { name: 'policy_acknowledgements.csv', records: lc.acks().filter((a) => ids.has(a.employee_id)).length, description: 'Policy acknowledgement register' },
    mandatory_documents: { name: 'mandatory_documents.csv', records: cc.documents().filter((d) => ids.has(d.owner_employee_id)).length, description: 'Who holds / is missing each required document' },
    fitness_blocks: { name: 'fitness_to_work_blocks.csv', records: cc.blocks().filter((b) => ids.has(b.employee_id)).length, description: 'Active & historical fitness-to-work blocks' },
  };
  return {
    id: p.id,
    name: p.name,
    standard: p.standard,
    facility_id: p.facility_id,
    facility_name: col.facilities().find((f) => f.id === p.facility_id)?.name ?? p.facility_id,
    department_id: p.department_id ?? null,
    department_name: p.department_id ? col.departments().find((d) => d.id === p.department_id)?.name ?? null : null,
    as_of: p.as_of,
    scope: p.scope,
    status,
    progress,
    created_by_name: empName(p.created_by),
    created_at: p.created_at,
    files: status === 'ready' ? p.scope.map((s) => FILES[s]).filter((f): f is NonNullable<typeof f> => !!f) : [],
  };
}

function itemDto(r: ItemRec): IsoItem {
  const d = daysTo(r.next_review_date);
  return { ...r, owner: empRef(r.owner_id), days_to_review: d, status: d !== null && d < 0 && r.status !== 'non_compliant' ? 'overdue' : r.status };
}

function certDto(r: CertRec): IsoCertificate {
  const d = daysTo(r.expiry_date);
  return { ...r, days_to_expiry: d, status: d === null ? 'active' : d < 0 ? 'expired' : d <= 90 ? 'expiring' : 'active' };
}

function findingDto(r: FindingRec): IsoFinding {
  const { closed_by, ...rest } = r;
  return {
    ...rest,
    owner: empRef(r.owner_id),
    item_label: r.item_id ? (() => {
      const it = lc.items().find((i) => i.id === r.item_id);
      return it ? `${it.standard} ${it.control_ref}` : null;
    })() : null,
    overdue: r.closure_status !== 'closed' && (daysTo(r.due_date) ?? 0) < 0,
    closed_by_name: closed_by ? empName(closed_by) : null,
  };
}

function requirementDto(r: RequirementRec): ComplianceRequirement {
  const applicable = col.employees().filter((e) => e.status !== 'exited' && e.status !== 'pre_joining' && appliesTo(r.applies_to, e));
  const compliant = applicable.filter((e) => {
    const it = evaluateEmployee(e).find((x) => x.requirement_id === r.id);
    return it && (it.state === 'compliant' || it.state === 'expiring');
  }).length;
  const label = r.kind === 'document' ? docType(r.type_key)?.name : credType(r.type_key)?.label;
  return { ...r, type_label: label ?? r.type_key, applies_to_label: appliesToLabel(r.applies_to), applicable_count: applicable.length, compliant_count: compliant };
}

function validateDates(issue?: string, expiry?: string) {
  const fe: Record<string, string> = {};
  if (!issue) fe.issue_date = 'Issue date is required';
  if (!expiry) fe.expiry_date = 'Expiry date is required';
  if (issue && expiry && expiry <= issue) fe.expiry_date = 'Expiry must be after the issue date';
  if (issue && issue > isoDate(0)) fe.issue_date = 'Issue date cannot be in the future';
  if (Object.keys(fe).length) badRequest('Please correct the highlighted fields.', fe);
}

function checkFile(name?: string, sizeKb?: number) {
  if (!name) badRequest('A file is required.', { file: 'Choose a file to upload' });
  if (!/\.(pdf|jpe?g|png)$/i.test(name)) badRequest('File type not allowed.', { file: 'Allowed: PDF, JPG, PNG' });
  if ((sizeKb ?? 0) > 10 * 1024) throw new MockError(413, 'payload_too_large', 'File is larger than 10 MB.');
}

/* ------------------------------------------------------------------ */
/* Handlers                                                            */
/* ------------------------------------------------------------------ */

function createDocument(c: Ctx, ownerId: string, body: any) {
  const e = empById(ownerId);
  if (!e) notFound('Employee');
  const isSelf = c.employee.id === ownerId;
  if (isSelf) c.require(['self.documents.upload', 'documents.manage']);
  else {
    c.require('documents.manage');
    if (!inScope(c, e)) notFound('Employee');
  }
  const t = docType(body?.type_id);
  if (!t) badRequest('Document type is required.', { type_id: 'Choose a document type' });
  if (!body?.title?.trim()) badRequest('Title is required.', { title: 'Enter a title' });
  if (t.has_expiry && !body?.expiry_date) badRequest('This document type needs an expiry date.', { expiry_date: 'Expiry date is required for this type' });
  checkFile(body?.file_name, body?.size_kb);
  const now = nowIso();
  const rec: DocRec = {
    id: newId('doc'),
    owner_employee_id: ownerId,
    type_id: t.id,
    title: body.title.trim(),
    status: 'pending_verification',
    issue_date: body.issue_date || null,
    expiry_date: body.expiry_date || null,
    reference_no: body.reference_no || null,
    tags: Array.isArray(body.tags) ? body.tags : [],
    versions: [{ id: newId('ver'), version_no: 1, file_name: body.file_name, size_kb: Number(body.size_kb ?? 200), hash: fakeHash(body.file_name + now), uploaded_by: c.employee.id, uploaded_at: now, signed: false, note: null }],
    uploaded_by: c.employee.id,
    uploaded_at: now,
    history: [{ at: now, action: 'Uploaded', by_name: c.employee.full_name }],
  };
  cc.documents().unshift(rec);
  audit(c, 'document.upload', 'document', rec.id, null, { title: rec.title, type: t.id });
  if (!isSelf) notify(ownerId, 'A document was added to your file', rec.title, '/me/documents');
  return docDto(c, rec, true);
}

function verifyDocument(req: MockRequest) {
  const c = ctx(req);
  c.require('documents.verify');
  const rec = cc.documents().find((d) => d.id === req.params.id);
  if (!rec || !inScope(c, empById(rec.owner_employee_id))) notFound('Document');
  if (rec.uploaded_by === c.employee.id || rec.owner_employee_id === c.employee.id) throw new MockError(403, 'SELF_VERIFY_FORBIDDEN', 'You cannot verify a document you submitted or own.');
  if (!canSeeContent(c, rec)) throw new MockError(403, 'SENSITIVE_DOCUMENT', 'This sensitive document needs an additional access grant.');
  if (rec.status !== 'pending_verification') conflict('INVALID_STATE', 'This document is not awaiting verification.');
  const result = req.body?.result;
  if (result !== 'verified' && result !== 'rejected') badRequest('Result must be verified or rejected.');
  if (result === 'rejected' && !req.body?.notes?.trim()) badRequest('A reason is required to reject.', { notes: 'Reason is required' });
  const before = rec.status;
  rec.status = result;
  rec.verified_by = c.employee.id;
  rec.verified_at = nowIso();
  rec.reject_reason = result === 'rejected' ? req.body.notes.trim() : null;
  rec.history.unshift({ at: rec.verified_at, action: result === 'verified' ? 'Verified' : 'Rejected', by_name: c.employee.full_name, note: req.body?.notes ?? null });
  audit(c, `document.${result}`, 'document', rec.id, { status: before }, { status: rec.status });
  notify(rec.owner_employee_id, `Document ${result}: ${rec.title}`, rec.reject_reason ?? undefined, '/me/documents');
  return docDto(c, rec, true);
}

function createCredential(c: Ctx, employeeId: string, body: any) {
  const e = empById(employeeId);
  if (!e) notFound('Employee');
  const isSelf = c.employee.id === employeeId;
  if (isSelf) c.require(['self.documents.upload', 'documents.manage']);
  else {
    c.require('documents.manage');
    if (!inScope(c, e)) notFound('Employee');
  }
  const t = credType(body?.cred_type);
  if (!t) badRequest('Credential type is required.', { cred_type: 'Choose a credential type' });
  if (!body?.number?.trim()) badRequest('Registration / certificate number is required.', { number: 'Required' });
  validateDates(body?.issue_date, body?.expiry_date);
  const authId = body?.authority_id || t.default_authority_id || 'auth_internal';
  const dup = cc.credentials().find((x) => x.number.toLowerCase() === body.number.trim().toLowerCase() && x.authority_id === authId);
  if (dup) conflict('DUPLICATE_CREDENTIAL', 'A credential with this number and issuing authority already exists.');
  const existing = cc.credentials().find((x) => x.employee_id === employeeId && x.cred_type === t.key && x.verification_status !== 'rejected');
  if (existing) conflict('CREDENTIAL_EXISTS', `${t.label} already exists for this employee — use Renew instead.`);
  const now = nowIso();
  const rec: CredRec = {
    id: newId('cred'),
    employee_id: employeeId,
    cred_type: t.key,
    number: body.number.trim(),
    authority_id: authId,
    issue_date: body.issue_date,
    expiry_date: body.expiry_date,
    verification_status: 'pending',
    primary_source_required: t.primary_source_required,
    primary_source_confirmed: false,
    submitted_by: c.employee.id,
    submitted_at: now,
    evidence_file_name: body.evidence_file_name ?? null,
    history: [{ at: now, action: 'Captured', by_name: c.employee.full_name }],
  };
  cc.credentials().unshift(rec);
  audit(c, 'credential.capture', 'credential', rec.id, null, { cred_type: t.key });
  return credDto(c, rec);
}

function verifyCredential(req: MockRequest) {
  const c = ctx(req);
  c.require('documents.verify');
  const rec = cc.credentials().find((x) => x.id === req.params.id);
  if (!rec || !inScope(c, empById(rec.employee_id))) notFound('Credential');
  const submitter = rec.pending_renewal?.submitted_by ?? rec.submitted_by;
  if (submitter === c.employee.id || rec.employee_id === c.employee.id) throw new MockError(403, 'SELF_VERIFY_FORBIDDEN', 'Separation of duties: you cannot verify a credential you submitted or hold.');
  const pendingPsv = rec.primary_source_required && !rec.primary_source_confirmed && rec.verification_status !== 'rejected';
  if (rec.verification_status !== 'pending' && !rec.pending_renewal && !pendingPsv) conflict('INVALID_STATE', 'Nothing is pending verification on this credential.');
  const { result, method, notes, source_ref, primary_source_confirmed } = req.body ?? {};
  if (result !== 'verified' && result !== 'rejected') badRequest('Result must be verified or rejected.');
  if (result === 'rejected' && !notes?.trim()) badRequest('A reason is required to reject.', { notes: 'Reason is required' });
  const now = nowIso();
  const before = { status: credStatus(rec) };
  if (rec.pending_renewal) {
    const r = rec.pending_renewal;
    if (result === 'verified') {
      rec.history.unshift({ at: now, action: `Renewal verified (was valid until ${rec.expiry_date})`, by_name: c.employee.full_name, note: notes ?? null });
      rec.number = r.number;
      rec.issue_date = r.issue_date;
      rec.expiry_date = r.expiry_date;
      rec.evidence_file_name = r.evidence_file_name ?? rec.evidence_file_name;
      rec.verification_status = 'verified';
      if (rec.primary_source_required) rec.primary_source_confirmed = !!primary_source_confirmed;
    } else {
      rec.history.unshift({ at: now, action: 'Renewal rejected', by_name: c.employee.full_name, note: notes });
    }
    rec.pending_renewal = null;
  } else if (result === 'verified') {
    rec.verification_status = 'verified';
    if (rec.primary_source_required) {
      rec.primary_source_confirmed = !!primary_source_confirmed;
      rec.primary_source_note = primary_source_confirmed ? `Confirmed with ${AUTHORITIES.find((a) => a.id === rec.authority_id)?.name ?? 'authority'}${source_ref ? ` (ref ${source_ref})` : ''}` : 'Document reviewed — awaiting primary-source confirmation from the authority.';
    }
    rec.reject_reason = null;
    rec.history.unshift({ at: now, action: rec.primary_source_required && !rec.primary_source_confirmed ? 'Document verified — primary source pending' : 'Verified', by_name: c.employee.full_name, note: notes ?? null });
  } else {
    rec.verification_status = 'rejected';
    rec.reject_reason = notes.trim();
    rec.history.unshift({ at: now, action: 'Rejected', by_name: c.employee.full_name, note: notes });
  }
  rec.verified_by = c.employee.id;
  rec.verified_at = now;
  rec.verification_method = method ?? 'document_review';
  rec.verification_notes = notes ?? null;
  evaluateBlocks();
  audit(c, `credential.${result}`, 'credential', rec.id, before, { status: credStatus(rec) });
  notify(rec.employee_id, `Credential ${result === 'verified' ? 'verified' : 'rejected'}: ${credType(rec.cred_type)?.label}`, notes, '/me/credentials');
  return credDto(c, rec);
}

export function registerMock() {
  /* ---------- Reference ---------- */
  mock.get('/compliance/document-types', (req) => (ctx(req), DOC_TYPES));
  mock.get('/compliance/credential-types', (req) => (ctx(req), CRED_TYPES));
  mock.get('/compliance/authorities', (req) => (ctx(req), AUTHORITIES));

  /* ---------- Dashboard / status ---------- */
  mock.get('/compliance/dashboard', (req) => {
    const c = ctx(req);
    c.require(['compliance.view', 'documents.view']);
    const s = complianceSummary(c, { facility_id: req.query.facility, department_id: req.query.department });
    const camps = lc.campaigns().filter((x) => x.status === 'active').map((x) => campaignDto(c, x));
    const targeted = camps.reduce((a, x) => a + x.targeted, 0);
    const acked = camps.reduce((a, x) => a + x.acknowledged, 0);
    return {
      evaluated_at: nowIso(),
      credentials: s.credCounts,
      employees: s.empStates,
      expiry_windows: s.windows,
      active_blocks: s.activeBlocks,
      pending_verifications: s.pending,
      policy_ack: { campaigns: camps.length, acknowledged: acked, targeted, pct: targeted ? Math.round((acked / targeted) * 100) : null },
      certificates_expiring_90: lc.certs().map(certDto).filter((x) => x.status !== 'active').length,
      open_findings: lc.findings().filter((f) => f.closure_status !== 'closed').length,
      by_department: Object.entries(s.byDept).map(([id, v]) => ({ department_id: id, department: col.departments().find((d) => d.id === id)?.name ?? id, ...v })),
      expiring_soon: s.expiringSoon.slice(0, 10).map((r) => credDto(c, r)),
    };
  });

  mock.get('/compliance/status', (req) => {
    const c = ctx(req);
    c.require(['compliance.view', 'documents.view']);
    const rows = col
      .employees()
      .filter((e) => e.status !== 'exited' && e.status !== 'pre_joining' && inScope(c, e))
      .filter((e) => (!req.query.department || e.department_id === req.query.department) && (!req.query.facility || e.facility_id === req.query.facility))
      .filter((e) => textMatch(req.query.q, e.full_name, e.employee_code))
      .map((e) => {
        const items = evaluateEmployee(e);
        return { employee: empRef(e.id), state: overallState(items), total: items.length, met: items.filter((i) => i.state === 'compliant' || i.state === 'expiring').length, gaps: items.filter((i) => i.state === 'non_compliant' || i.state === 'in_grace').map((i) => i.name), completeness_pct: completeness(items) };
      })
      .filter((r) => !req.query.state || r.state === req.query.state);
    return paginate(rows, req.query);
  });

  /* ---------- Documents ---------- */
  mock.get('/compliance/documents', (req) => {
    const c = ctx(req);
    c.require('documents.view');
    const q = req.query;
    let items = cc.documents().filter((d) => {
      const e = empById(d.owner_employee_id);
      if (!e || !inScope(c, e)) return false;
      if (q.owner && d.owner_employee_id !== q.owner) return false;
      if (q.type && d.type_id !== q.type) return false;
      if (q.category && docType(d.type_id)?.category !== q.category) return false;
      if (q.department && e.department_id !== q.department) return false;
      if (q.facility && e.facility_id !== q.facility) return false;
      if (q.status && docStatus(d) !== q.status) return false;
      if (q.expiry) {
        const days = daysTo(d.expiry_date);
        if (q.expiry === 'expired' ? !(days !== null && days < 0) : !(days !== null && days >= 0 && days <= Number(q.expiry))) return false;
      }
      return textMatch(q.q, d.title, e.full_name, e.employee_code, docType(d.type_id)?.name);
    });
    items = [...items].sort((a, b) => b.uploaded_at.localeCompare(a.uploaded_at));
    const page = paginate(items, q);
    return { ...page, items: page.items.map((d) => docDto(c, d)) };
  });

  mock.post('/compliance/documents', (req) => {
    const c = ctx(req);
    return createDocument(c, req.body?.owner_employee_id, req.body);
  });

  const getDoc = (c: Ctx, id: string) => {
    const rec = cc.documents().find((d) => d.id === id);
    if (!rec) notFound('Document');
    const isSelf = rec.owner_employee_id === c.employee.id;
    if (!isSelf && !(c.can(['documents.view', 'compliance.view']) && inScope(c, empById(rec.owner_employee_id)))) notFound('Document');
    return rec;
  };

  mock.get('/compliance/documents/:id', (req) => {
    const c = ctx(req);
    const rec = getDoc(c, req.params.id!);
    const dto = docDto(c, rec, true);
    audit(c, dto.locked ? 'document.access_denied' : 'document.view', 'document', rec.id);
    return dto;
  });

  mock.get('/compliance/documents/:id/versions', (req) => {
    const c = ctx(req);
    const rec = getDoc(c, req.params.id!);
    if (!canSeeContent(c, rec)) throw new MockError(403, 'SENSITIVE_DOCUMENT', 'You need an additional grant to view this document.');
    return docDto(c, rec, true).versions ?? [];
  });

  mock.post('/compliance/documents/:id/versions', (req) => {
    const c = ctx(req);
    const rec = getDoc(c, req.params.id!);
    const dto = docDto(c, rec);
    if (!dto.can_add_version) forbidden('You cannot add a version to this document.');
    checkFile(req.body?.file_name, req.body?.size_kb);
    const now = nowIso();
    const v = { id: newId('ver'), version_no: (rec.versions[0]?.version_no ?? 0) + 1, file_name: req.body.file_name, size_kb: Number(req.body.size_kb ?? 200), hash: fakeHash(req.body.file_name + now), uploaded_by: c.employee.id, uploaded_at: now, signed: false, note: req.body.note ?? null };
    rec.versions.unshift(v);
    rec.status = 'pending_verification';
    rec.uploaded_by = c.employee.id;
    rec.uploaded_at = now;
    rec.verified_by = null;
    rec.verified_at = null;
    rec.reject_reason = null;
    if (req.body?.expiry_date) rec.expiry_date = req.body.expiry_date;
    rec.history.unshift({ at: now, action: `Version ${v.version_no} uploaded`, by_name: c.employee.full_name, note: v.note });
    audit(c, 'document.version_add', 'document', rec.id, null, { version_no: v.version_no });
    return docDto(c, rec, true);
  });

  mock.get('/compliance/documents/:id/versions/:vid/download', (req) => {
    const c = ctx(req);
    const rec = getDoc(c, req.params.id!);
    if (!canSeeContent(c, rec)) {
      audit(c, 'document.download_denied', 'document', rec.id);
      throw new MockError(403, 'SENSITIVE_DOCUMENT', 'Download refused — this document needs an additional access grant. The attempt has been logged.');
    }
    const v = rec.versions.find((x) => x.id === req.params.vid);
    if (!v) notFound('Version');
    const scan = scanState(v);
    if (scan === 'quarantined') conflict('FILE_QUARANTINED', 'This file failed the virus scan and is quarantined.');
    if (scan === 'pending') conflict('SCAN_PENDING', 'The file is still being scanned. Try again in a few seconds.');
    audit(c, 'document.download', 'document', rec.id, null, { version: v.version_no });
    const exp = new Date(Date.now() + 5 * 60_000).toISOString();
    return { url: `https://files.cityhospital.example/hr-vault/${rec.id}/${v.id}/${encodeURIComponent(v.file_name)}?X-Signature=${hash(v.id + exp).toString(16)}&X-Expires=300`, expires_at: exp, file_name: v.file_name };
  });

  mock.post('/documents/:id/verify', verifyDocument);
  mock.post('/compliance/documents/:id/verify', verifyDocument);

  /* ---------- Per-employee (Core HR profile tabs + self-service) ---------- */
  mock.get('/employees/:id/documents', (req) => {
    const c = ctx(req);
    const e = employeeOr404(c, req.params.id!, ['documents.view', 'compliance.view']);
    const checklist = evaluateEmployee(e);
    return {
      items: cc
        .documents()
        .filter((d) => d.owner_employee_id === e.id)
        .sort((a, b) => b.uploaded_at.localeCompare(a.uploaded_at))
        .map((d) => docDto(c, d, true)),
      checklist: checklist.filter((i) => i.kind === 'document'),
      completeness_pct: completeness(checklist.filter((i) => i.kind === 'document')),
      can_upload: c.employee.id === e.id ? c.can('self.documents.upload') : c.can('documents.manage'),
    };
  });
  mock.post('/employees/:id/documents', (req) => createDocument(ctx(req), req.params.id!, req.body));

  mock.get('/employees/:id/credentials', (req) => {
    const c = ctx(req);
    const e = employeeOr404(c, req.params.id!, ['documents.view', 'compliance.view']);
    evaluateBlocks();
    const block = cc.blocks().find((b) => b.employee_id === e.id && !b.cleared_at);
    return {
      employee: empRef(e.id),
      items: cc
        .credentials()
        .filter((x) => x.employee_id === e.id)
        .map((x) => credDto(c, x))
        .sort((a, b) => (a.days_to_expiry ?? 99999) - (b.days_to_expiry ?? 99999)),
      requirements: evaluateEmployee(e).filter((i) => i.kind === 'credential'),
      fitness_block: block ? blockDto(block) : null,
      can_add: c.employee.id === e.id ? c.can('self.documents.upload') : c.can('documents.manage'),
    };
  });
  mock.post('/employees/:id/credentials', (req) => createCredential(ctx(req), req.params.id!, req.body));

  /* ---------- Credentials ---------- */
  mock.get('/compliance/credentials', (req) => {
    const c = ctx(req);
    c.require(['compliance.view', 'documents.view']);
    const q = req.query;
    let items = cc.credentials().filter((x) => {
      const e = empById(x.employee_id);
      if (!e || !inScope(c, e)) return false;
      if (q.employee && x.employee_id !== q.employee) return false;
      if (q.type && x.cred_type !== q.type) return false;
      if (q.department && e.department_id !== q.department) return false;
      if (q.status && credStatus(x) !== q.status) return false;
      if (q.expiring_within) {
        const d = daysTo(x.expiry_date);
        if (!(d !== null && d >= 0 && d <= Number(q.expiring_within))) return false;
      }
      return textMatch(q.q, e.full_name, e.employee_code, x.number, credType(x.cred_type)?.label);
    });
    items = [...items].sort((a, b) => a.expiry_date.localeCompare(b.expiry_date));
    const page = paginate(items, q);
    return { ...page, items: page.items.map((x) => credDto(c, x)) };
  });

  mock.post('/compliance/credentials', (req) => createCredential(ctx(req), req.body?.employee_id, req.body));

  mock.put('/compliance/credentials/:id', (req) => {
    const c = ctx(req);
    const rec = cc.credentials().find((x) => x.id === req.params.id);
    if (!rec) notFound('Credential');
    const dto = credDto(c, rec);
    if (!dto.can_renew) forbidden();
    if (rec.verification_status === 'verified') conflict('INVALID_STATE', 'Verified credentials cannot be edited — use Renew to submit new details.');
    validateDates(req.body?.issue_date ?? rec.issue_date, req.body?.expiry_date ?? rec.expiry_date);
    Object.assign(rec, {
      number: req.body?.number ?? rec.number,
      issue_date: req.body?.issue_date ?? rec.issue_date,
      expiry_date: req.body?.expiry_date ?? rec.expiry_date,
      authority_id: req.body?.authority_id ?? rec.authority_id,
      evidence_file_name: req.body?.evidence_file_name ?? rec.evidence_file_name,
      verification_status: 'pending',
      submitted_by: c.employee.id,
      submitted_at: nowIso(),
      reject_reason: null,
    });
    rec.history.unshift({ at: nowIso(), action: 'Resubmitted', by_name: c.employee.full_name });
    audit(c, 'credential.update', 'credential', rec.id);
    return credDto(c, rec);
  });

  mock.post('/credentials/:id/verify', verifyCredential);
  mock.post('/compliance/credentials/:id/verify', verifyCredential);

  mock.post('/compliance/credentials/:id/renew', (req) => {
    const c = ctx(req);
    const rec = cc.credentials().find((x) => x.id === req.params.id);
    if (!rec) notFound('Credential');
    if (!credDto(c, rec).can_renew) forbidden('You cannot renew this credential.');
    if (rec.pending_renewal) conflict('RENEWAL_PENDING', 'A renewal is already awaiting verification.');
    if (rec.verification_status === 'rejected') conflict('INVALID_STATE', 'Resubmit the rejected credential instead of renewing it.');
    const { number, issue_date, expiry_date, evidence_file_name } = req.body ?? {};
    validateDates(issue_date, expiry_date);
    if (expiry_date <= rec.expiry_date) badRequest('The renewed expiry must be later than the current expiry.', { expiry_date: `Must be after ${rec.expiry_date}` });
    checkFile(evidence_file_name, req.body?.size_kb);
    rec.pending_renewal = { number: number?.trim() || rec.number, issue_date, expiry_date, evidence_file_name, submitted_by: c.employee.id, submitted_by_name: c.employee.full_name, submitted_at: nowIso() };
    rec.history.unshift({ at: nowIso(), action: 'Renewal submitted', by_name: c.employee.full_name });
    audit(c, 'credential.renew', 'credential', rec.id);
    return credDto(c, rec);
  });

  mock.get('/compliance/verification-queue', (req) => {
    const c = ctx(req);
    c.require('documents.verify');
    const creds = cc
      .credentials()
      .filter((x) => inScope(c, empById(x.employee_id)))
      .filter((x) => x.verification_status === 'pending' || !!x.pending_renewal || (x.primary_source_required && !x.primary_source_confirmed && x.verification_status !== 'rejected'))
      .map((x) => credDto(c, x));
    const docs = cc
      .documents()
      .filter((d) => d.status === 'pending_verification' && inScope(c, empById(d.owner_employee_id)))
      .map((d) => docDto(c, d, true));
    return { credentials: creds, documents: docs };
  });

  /* ---------- Requirements ---------- */
  mock.get('/compliance/requirements', (req) => {
    const c = ctx(req);
    c.require(['compliance.view', 'documents.view']);
    return cc.requirements().map(requirementDto);
  });
  mock.get('/requirements', (req) => {
    const c = ctx(req);
    c.require(['compliance.view', 'documents.view']);
    return cc.requirements().map(requirementDto);
  });
  const saveReq = (req: MockRequest, existing?: RequirementRec) => {
    const c = ctx(req);
    c.require('compliance.manage');
    const b = req.body ?? {};
    if (!b.name?.trim()) badRequest('Name is required.', { name: 'Required' });
    if (!['credential', 'document', 'training'].includes(b.kind)) badRequest('Kind is required.', { kind: 'Required' });
    if (!b.type_key) badRequest('Requirement type is required.', { type_key: 'Required' });
    const grace = Number(b.grace_days ?? 0);
    if (grace < 0 || grace > 180) badRequest('Grace must be between 0 and 180 days.', { grace_days: '0–180' });
    const data = { name: b.name.trim(), kind: b.kind, type_key: b.type_key, applies_to: b.applies_to ?? {}, blocking: !!b.blocking, grace_days: grace, validity_rule: b.validity_rule ?? '', effective_from: b.effective_from || isoDate(0) };
    if (existing) {
      const before = { ...existing };
      Object.assign(existing, data, { version: existing.version + 1 });
      audit(c, 'requirement.update', 'compliance_requirement', existing.id, before, existing);
      evaluateBlocks();
      return requirementDto(existing);
    }
    const rec: RequirementRec = { id: newId('req'), version: 1, ...data };
    cc.requirements().push(rec);
    audit(c, 'requirement.create', 'compliance_requirement', rec.id, null, rec);
    evaluateBlocks();
    return requirementDto(rec);
  };
  mock.post('/compliance/requirements', (req) => saveReq(req));
  mock.put('/compliance/requirements/:id', (req) => {
    const r = cc.requirements().find((x) => x.id === req.params.id);
    if (!r) notFound('Requirement');
    return saveReq(req, r);
  });
  mock.delete('/compliance/requirements/:id', (req) => {
    const c = ctx(req);
    c.require('compliance.manage');
    const r = cc.requirements().find((x) => x.id === req.params.id);
    if (!r) notFound('Requirement');
    if (cc.blocks().some((b) => b.requirement_id === r.id && !b.cleared_at)) conflict('REQUIREMENT_IN_USE', 'Active fitness-to-work blocks reference this requirement. Clear them first.');
    db.remove('compliance_requirements', r.id);
    audit(c, 'requirement.delete', 'compliance_requirement', r.id, r, null);
    return { ok: true };
  });

  /* ---------- Fitness-to-work ---------- */
  mock.get('/compliance/fitness-blocks', (req) => {
    const c = ctx(req);
    const blocks = evaluateBlocks();
    const own = req.query.employee === c.employee.id;
    if (!own) c.require(['compliance.view', 'documents.view', 'roster.view']);
    let items = blocks.filter((b) => (own ? b.employee_id === c.employee.id : inScope(c, empById(b.employee_id)))).map(blockDto);
    if (req.query.employee) items = items.filter((b) => b.employee_id === req.query.employee);
    if (req.query.state && req.query.state !== 'all') items = items.filter((b) => (req.query.state === 'active' ? b.state !== 'cleared' : b.state === req.query.state));
    return items;
  });
  mock.post('/compliance/fitness-blocks/:id/override', (req) => {
    const c = ctx(req);
    c.require('compliance.manage');
    const b = cc.blocks().find((x) => x.id === req.params.id);
    if (!b || !inScope(c, empById(b.employee_id))) notFound('Block');
    if (b.cleared_at) conflict('INVALID_STATE', 'This block is already cleared.');
    if (b.employee_id === c.employee.id) throw new MockError(403, 'SELF_OVERRIDE_FORBIDDEN', 'You cannot override your own fitness-to-work block.');
    const reason = String(req.body?.reason ?? '').trim();
    if (reason.length < 10) badRequest('A reason of at least 10 characters is required.', { reason: 'Explain why the override is safe' });
    const hours = Number(req.body?.hours ?? 0);
    if (!(hours >= 1 && hours <= 168)) badRequest('Override must be time-boxed between 1 and 168 hours.', { hours: '1–168 hours' });
    const before = blockDto(b);
    b.override_by = c.employee.id;
    b.override_reason = reason;
    b.override_until = new Date(Date.now() + hours * 3600_000).toISOString();
    audit(c, 'fitness_block.override', 'fitness_block', b.id, before, blockDto(b));
    notify(b.employee_id, 'Temporary fitness-to-work override granted', `Valid for ${hours} hour(s). Renew your credential to clear the block.`, '/me/credentials');
    return blockDto(b);
  });
  mock.post('/compliance/fitness-blocks/:id/revoke-override', (req) => {
    const c = ctx(req);
    c.require('compliance.manage');
    const b = cc.blocks().find((x) => x.id === req.params.id);
    if (!b) notFound('Block');
    b.override_until = new Date().toISOString();
    audit(c, 'fitness_block.override_revoked', 'fitness_block', b.id);
    return blockDto(b);
  });

  /* ---------- E-signature ---------- */
  mock.get('/compliance/signature-requests', (req) => {
    const c = ctx(req);
    let items = lc.signatures();
    if (req.query.assignee === 'me') items = items.filter((r) => r.signers.some((s) => s.employee_id === c.employee.id) && r.state !== 'draft');
    else {
      c.require(['compliance.manage', 'documents.manage']);
      items = items.filter((r) => r.signers.some((s) => inScope(c, empById(s.employee_id))));
    }
    let out = items.map((r) => sigDto(c, r));
    if (req.query.state) out = out.filter((r) => r.state === req.query.state);
    return out.sort((a, b) => b.created_at.localeCompare(a.created_at));
  });

  mock.post('/compliance/signature-requests', (req) => {
    const c = ctx(req);
    c.require(['compliance.manage', 'documents.manage']);
    const b = req.body ?? {};
    if (!b.title?.trim()) badRequest('Title is required.', { title: 'Required' });
    const signers: { employee_id: string; role: Signer['role'] }[] = Array.isArray(b.signers) ? b.signers.filter((s: any) => s?.employee_id) : [];
    if (!signers.length) badRequest('At least one signer is required.', { signers: 'Add a signer' });
    const ids = signers.map((s) => s.employee_id);
    if (new Set(ids).size !== ids.length) throw new MockError(422, 'COUNTERSIGNER_SAME_AS_SIGNER', 'The countersigner must be a different person from the signer.', { countersigner: 'Must differ from the signer' });
    if (!b.deadline || b.deadline < isoDate(0)) badRequest('Deadline must be today or later.', { deadline: 'Pick a future date' });
    const now = nowIso();
    const rec: SigRec = {
      id: newId('sig'),
      title: b.title.trim(),
      document_id: b.document_id ?? null,
      version_no: Number(b.version_no ?? 1),
      kind: b.kind === 'ack' ? 'ack' : 'sign',
      mode: b.mode === 'parallel' ? 'parallel' : 'sequential',
      signers: signers.map((s, i) => ({ employee_id: s.employee_id, role: b.kind === 'ack' ? 'acknowledger' : s.role ?? 'signer', order: i + 1, status: 'pending', acted_at: null, decline_reason: null })),
      state: b.send ? 'sent' : 'draft',
      deadline: b.deadline,
      created_by: c.employee.id,
      created_at: now,
      events: [{ at: now, action: b.send ? 'Created & sent' : 'Created as draft', by_name: c.employee.full_name }],
    };
    lc.signatures().unshift(rec);
    if (b.send) rec.signers.filter((s) => rec.mode === 'parallel' || s.order === 1).forEach((s) => notify(s.employee_id, `${rec.kind === 'ack' ? 'Acknowledgement' : 'Signature'} requested: ${rec.title}`, `Due ${rec.deadline}`, '/me/sign'));
    audit(c, 'signature_request.create', 'signature_request', rec.id);
    return sigDto(c, rec);
  });

  const sigOr404 = (c: Ctx, id: string) => {
    const r = lc.signatures().find((x) => x.id === id);
    if (!r) notFound('Signature request');
    const involved = r.signers.some((s) => s.employee_id === c.employee.id);
    if (!involved && !c.can(['compliance.manage', 'documents.manage'])) notFound('Signature request');
    return r;
  };

  mock.post('/compliance/signature-requests/:id/send', (req) => {
    const c = ctx(req);
    c.require(['compliance.manage', 'documents.manage']);
    const r = sigOr404(c, req.params.id!);
    if (r.state !== 'draft') conflict('INVALID_STATE', 'Only drafts can be sent.');
    r.state = 'sent';
    r.events.unshift({ at: nowIso(), action: 'Sent', by_name: c.employee.full_name });
    r.signers.filter((s) => r.mode === 'parallel' || s.order === 1).forEach((s) => notify(s.employee_id, `Signature requested: ${r.title}`, `Due ${r.deadline}`, '/me/sign'));
    audit(c, 'signature_request.send', 'signature_request', r.id);
    return sigDto(c, r);
  });

  mock.post('/compliance/signature-requests/:id/view', (req) => {
    const c = ctx(req);
    const r = sigOr404(c, req.params.id!);
    const me = r.signers.find((s) => s.employee_id === c.employee.id && s.status === 'pending');
    if (me && myAction(c, r)) {
      me.status = 'viewed';
      if (r.state === 'sent') r.state = 'viewed';
      r.events.unshift({ at: nowIso(), action: `Viewed by ${c.employee.full_name}`, by_name: c.employee.full_name });
    }
    return sigDto(c, r);
  });

  const complete = (req: MockRequest, kind: 'sign' | 'acknowledge') => {
    const c = ctx(req);
    const r = sigOr404(c, req.params.id!);
    if (sigState(r) === 'expired') conflict('REQUEST_EXPIRED', 'This request has expired. Ask HR to reissue it.');
    if (Number(req.body?.version_no ?? r.version_no) !== r.version_no) conflict('SUPERSEDED_VERSION', 'This version has been superseded. Refresh to sign the current version.');
    const action = myAction(c, r);
    if (!action) conflict('INVALID_STATE', 'There is nothing for you to sign on this request right now.');
    if ((kind === 'sign') !== (action === 'sign')) conflict('INVALID_STATE', `This request needs ${action === 'sign' ? 'a signature' : 'an acknowledgement'}.`);
    if (kind === 'sign' && !req.body?.consent) badRequest('Confirm that you intend to sign.', { consent: 'Required' });
    if (kind === 'acknowledge' && !req.body?.confirm) badRequest('Confirm that you have read and understood the document.', { confirm: 'Required' });
    const me = r.signers.find((s) => s.employee_id === c.employee.id && (s.status === 'pending' || s.status === 'viewed'))!;
    me.status = kind === 'sign' ? 'signed' : 'acknowledged';
    me.acted_at = nowIso();
    const label = kind === 'sign' ? (me.role === 'countersigner' ? 'Countersigned' : 'Signed') : 'Acknowledged';
    r.events.unshift({ at: me.acted_at, action: `${label} by ${c.employee.full_name}`, by_name: c.employee.full_name, note: `IP 10.0.0.24 · ${fakeHash(r.id + r.version_no)}` });
    const allDone = r.signers.every((s) => s.status === 'signed' || s.status === 'acknowledged');
    if (allDone) {
      r.state = 'completed';
      r.events.unshift({ at: nowIso(), action: 'Completed — evidence sealed', by_name: 'System' });
      notify(r.created_by, `Completed: ${r.title}`, undefined, '/compliance/signatures');
    } else {
      r.state = kind === 'sign' ? 'signed' : 'acknowledged';
      const next = r.signers.find((s) => s.status === 'pending' || s.status === 'viewed');
      if (next && r.mode === 'sequential') notify(next.employee_id, `${next.role === 'countersigner' ? 'Countersignature' : 'Signature'} requested: ${r.title}`, `Due ${r.deadline}`, '/me/sign');
    }
    audit(c, `signature_request.${kind}`, 'signature_request', r.id);
    return sigDto(c, r);
  };
  mock.post('/compliance/signature-requests/:id/sign', (req) => complete(req, 'sign'));
  mock.post('/compliance/signature-requests/:id/acknowledge', (req) => complete(req, 'acknowledge'));
  mock.post('/compliance/signature-requests/:id/decline', (req) => {
    const c = ctx(req);
    const r = sigOr404(c, req.params.id!);
    if (!myAction(c, r)) conflict('INVALID_STATE', 'There is nothing for you to decline on this request.');
    const reason = String(req.body?.reason ?? '').trim();
    if (reason.length < 3) badRequest('A reason is required to decline.', { reason: 'Required' });
    const me = r.signers.find((s) => s.employee_id === c.employee.id && (s.status === 'pending' || s.status === 'viewed'))!;
    me.status = 'declined';
    me.acted_at = nowIso();
    me.decline_reason = reason;
    r.state = 'declined';
    r.events.unshift({ at: me.acted_at, action: `Declined by ${c.employee.full_name}`, by_name: c.employee.full_name, note: reason });
    notify(r.created_by, `Declined: ${r.title}`, reason, '/compliance/signatures');
    audit(c, 'signature_request.decline', 'signature_request', r.id);
    return sigDto(c, r);
  });

  /* ---------- Acknowledgement campaigns ---------- */
  mock.get('/compliance/ack-campaigns', (req) => {
    const c = ctx(req);
    if (req.query.mine === 'true') return lc.campaigns().map((x) => campaignDto(c, x)).filter((x) => x.i_am_targeted);
    c.require(['compliance.view', 'documents.manage']);
    return lc.campaigns().map((x) => campaignDto(c, x));
  });
  mock.post('/compliance/ack-campaigns', (req) => {
    const c = ctx(req);
    c.require(['compliance.manage', 'documents.manage']);
    const b = req.body ?? {};
    if (!b.title?.trim()) badRequest('Title is required.', { title: 'Required' });
    if (!b.version?.trim()) badRequest('Document version is required.', { version: 'Required' });
    if (!b.due_date || b.due_date < isoDate(0)) badRequest('Due date must be today or later.', { due_date: 'Pick a future date' });
    const target = { cadres: b.cadres?.length ? b.cadres : undefined, department_ids: b.department_ids?.length ? b.department_ids : undefined };
    const rec: CampaignRec = { id: newId('ack'), title: b.title.trim(), document_title: b.document_title?.trim() || b.title.trim(), version: b.version.trim(), target, target_label: b.target_label || appliesToLabel(target), due_date: b.due_date, status: 'active', created_by: c.employee.id, created_at: nowIso() };
    lc.campaigns().unshift(rec);
    campaignTargets(rec).forEach((e) => notify(e.id, `Please acknowledge: ${rec.title}`, `Due ${rec.due_date}`, '/me/sign'));
    audit(c, 'ack_campaign.create', 'ack_campaign', rec.id);
    return campaignDto(c, rec);
  });
  mock.get('/compliance/ack-campaigns/:id/status', (req) => {
    const c = ctx(req);
    c.require(['compliance.view', 'documents.manage']);
    const cmp = lc.campaigns().find((x) => x.id === req.params.id);
    if (!cmp) notFound('Campaign');
    const targets = campaignTargets(cmp).filter((e) => inScope(c, e));
    const acks = lc.acks().filter((a) => a.campaign_id === cmp.id && a.version_acked === cmp.version);
    return {
      ...campaignDto(c, cmp),
      outstanding: targets.filter((e) => !acks.some((a) => a.employee_id === e.id)).map((e) => ({ ...empRef(e.id)!, reminded_at: null })),
      done: targets
        .map((e) => ({ e, a: acks.find((a) => a.employee_id === e.id) }))
        .filter((x) => !!x.a)
        .map((x) => ({ ...empRef(x.e.id)!, acknowledged_at: x.a!.acknowledged_at, version_acked: x.a!.version_acked })),
    };
  });
  mock.post('/compliance/ack-campaigns/:id/acknowledge', (req) => {
    const c = ctx(req);
    c.require('self.policy.acknowledge');
    const cmp = lc.campaigns().find((x) => x.id === req.params.id);
    if (!cmp) notFound('Campaign');
    if (cmp.status !== 'active') conflict('INVALID_STATE', 'This campaign is closed.');
    if (!appliesTo(cmp.target, c.employee)) forbidden('This campaign is not addressed to you.');
    if (!req.body?.confirm) badRequest('Confirm that you have read and understood the document.');
    if (lc.acks().some((a) => a.campaign_id === cmp.id && a.employee_id === c.employee.id && a.version_acked === cmp.version)) conflict('ALREADY_ACKNOWLEDGED', 'You have already acknowledged this version.');
    lc.acks().unshift({ id: newId('ak'), campaign_id: cmp.id, employee_id: c.employee.id, acknowledged_at: nowIso(), version_acked: cmp.version });
    audit(c, 'acknowledgement.complete', 'ack_campaign', cmp.id, null, { version: cmp.version });
    return campaignDto(c, cmp);
  });
  mock.post('/compliance/ack-campaigns/:id/remind', (req) => {
    const c = ctx(req);
    c.require(['compliance.manage', 'documents.manage']);
    const cmp = lc.campaigns().find((x) => x.id === req.params.id);
    if (!cmp) notFound('Campaign');
    const acked = new Set(lc.acks().filter((a) => a.campaign_id === cmp.id && a.version_acked === cmp.version).map((a) => a.employee_id));
    const out = campaignTargets(cmp).filter((e) => !acked.has(e.id) && inScope(c, e));
    out.forEach((e) => notify(e.id, `Reminder: acknowledge ${cmp.title}`, `Due ${cmp.due_date}`, '/me/sign'));
    audit(c, 'ack_campaign.remind', 'ack_campaign', cmp.id, null, { count: out.length });
    return { reminded: out.length };
  });
  mock.post('/compliance/ack-campaigns/:id/close', (req) => {
    const c = ctx(req);
    c.require(['compliance.manage', 'documents.manage']);
    const cmp = lc.campaigns().find((x) => x.id === req.params.id);
    if (!cmp) notFound('Campaign');
    cmp.status = 'closed';
    audit(c, 'ack_campaign.close', 'ack_campaign', cmp.id);
    return campaignDto(c, cmp);
  });

  /* ---------- Audit packs ---------- */
  mock.get('/compliance/audit-packs', (req) => {
    const c = ctx(req);
    c.require('compliance.audit_pack');
    return lc.packs().map(packDto);
  });
  mock.post('/compliance/audit-packs', (req) => {
    const c = ctx(req);
    c.require('compliance.audit_pack');
    const b = req.body ?? {};
    if (!b.facility_id) badRequest('Facility is required.', { facility_id: 'Required' });
    if (!b.as_of || b.as_of > isoDate(0)) badRequest('As-of date must be today or earlier.', { as_of: 'Cannot be in the future' });
    if (!Array.isArray(b.scope) || !b.scope.length) badRequest('Pick at least one register for the pack.', { scope: 'Pick at least one' });
    const rec: PackRec = { id: newId('pack'), name: b.name?.trim() || `${b.standard ?? 'NABH'} pack — ${b.as_of}`, standard: b.standard ?? 'NABH', facility_id: b.facility_id, department_id: b.department_id || null, as_of: b.as_of, scope: b.scope, created_by: c.employee.id, created_at: nowIso() };
    lc.packs().unshift(rec);
    audit(c, 'audit_pack.compile', 'audit_pack', rec.id, null, { scope: rec.scope });
    return { job_id: rec.id, ...packDto(rec) };
  });
  mock.get('/compliance/audit-packs/:id', (req) => {
    const c = ctx(req);
    c.require('compliance.audit_pack');
    const p = lc.packs().find((x) => x.id === req.params.id);
    if (!p) notFound('Audit pack');
    return packDto(p);
  });
  mock.post('/compliance/audit-packs/:id/export', (req) => {
    const c = ctx(req);
    c.require('compliance.audit_pack');
    const p = lc.packs().find((x) => x.id === req.params.id);
    if (!p) notFound('Audit pack');
    audit(c, 'audit_pack.export', 'audit_pack', p.id);
    return { ok: true };
  });

  /* ---------- ISO & compliance items (Overview §31.14) ---------- */
  mock.get('/compliance/items', (req) => {
    const c = ctx(req);
    c.require('compliance.view');
    return lc.items().map(itemDto).filter((i) => textMatch(req.query.q, i.title, i.standard, i.control_ref));
  });
  mock.post('/compliance/items', (req) => {
    const c = ctx(req);
    c.require('compliance.manage');
    const b = req.body ?? {};
    const fe: Record<string, string> = {};
    if (!b.title?.trim()) fe.title = 'Required';
    if (!b.standard?.trim()) fe.standard = 'Required';
    if (!b.control_ref?.trim()) fe.control_ref = 'Required';
    if (!b.owner_id) fe.owner_id = 'Required';
    if (!b.next_review_date) fe.next_review_date = 'Required';
    if (Object.keys(fe).length) badRequest('Please correct the highlighted fields.', fe);
    const rec: ItemRec = { id: newId('iso'), title: b.title.trim(), standard: b.standard.trim(), control_ref: b.control_ref.trim(), owner_id: b.owner_id, status: 'in_progress', review_frequency: b.review_frequency ?? 'quarterly', next_review_date: b.next_review_date, evidence: [] };
    lc.items().unshift(rec);
    audit(c, 'iso_item.create', 'compliance_item', rec.id, null, rec);
    return itemDto(rec);
  });
  mock.patch('/compliance/items/:id', (req) => {
    const c = ctx(req);
    c.require('compliance.manage');
    const r = lc.items().find((x) => x.id === req.params.id);
    if (!r) notFound('Item');
    const before = { ...r };
    const b = req.body ?? {};
    if (b.status) r.status = b.status;
    if (b.next_review_date) r.next_review_date = b.next_review_date;
    if (b.owner_id) r.owner_id = b.owner_id;
    if (b.review_frequency) r.review_frequency = b.review_frequency;
    audit(c, 'iso_item.update', 'compliance_item', r.id, before, r);
    return itemDto(r);
  });
  mock.post('/compliance/items/:id/evidence', (req) => {
    const c = ctx(req);
    c.require('compliance.manage');
    const r = lc.items().find((x) => x.id === req.params.id);
    if (!r) notFound('Item');
    checkFile(req.body?.file_name, req.body?.size_kb);
    r.evidence.unshift({ id: newId('evd'), file_name: req.body.file_name, uploaded_at: nowIso(), uploaded_by_name: c.employee.full_name, note: req.body?.note ?? null });
    audit(c, 'iso_item.evidence', 'compliance_item', r.id);
    return itemDto(r);
  });
  mock.get('/compliance/certificates', (req) => {
    const c = ctx(req);
    c.require('compliance.view');
    return lc.certs().map(certDto).sort((a, b) => a.expiry_date.localeCompare(b.expiry_date));
  });
  mock.post('/compliance/certificates', (req) => {
    const c = ctx(req);
    c.require('compliance.manage');
    const b = req.body ?? {};
    const fe: Record<string, string> = {};
    for (const k of ['title', 'issuer', 'certificate_no', 'issue_date', 'expiry_date']) if (!b[k]) fe[k] = 'Required';
    if (b.issue_date && b.expiry_date && b.expiry_date <= b.issue_date) fe.expiry_date = 'Must be after issue date';
    if (Object.keys(fe).length) badRequest('Please correct the highlighted fields.', fe);
    const rec: CertRec = { id: newId('cert'), title: b.title, standard: b.standard ?? '', issuer: b.issuer, certificate_no: b.certificate_no, issue_date: b.issue_date, expiry_date: b.expiry_date, scope: b.scope ?? '', file_ref: b.file_ref ?? null };
    lc.certs().unshift(rec);
    audit(c, 'iso_certificate.create', 'certificate', rec.id, null, rec);
    return certDto(rec);
  });
  mock.get('/compliance/expiring', (req) => {
    const c = ctx(req);
    c.require('compliance.view');
    const within = Number(req.query.within ?? 90);
    return {
      certificates: lc.certs().map(certDto).filter((x) => (x.days_to_expiry ?? 9999) <= within),
      reviews: lc.items().map(itemDto).filter((x) => (x.days_to_review ?? 9999) <= within),
    };
  });
  mock.get('/compliance/findings', (req) => {
    const c = ctx(req);
    c.require('compliance.view');
    let items = lc.findings().map(findingDto);
    if (req.query.status) items = items.filter((f) => f.closure_status === req.query.status);
    return items;
  });
  mock.post('/compliance/findings', (req) => {
    const c = ctx(req);
    c.require('compliance.manage');
    const b = req.body ?? {};
    const fe: Record<string, string> = {};
    for (const k of ['source', 'severity', 'description', 'owner_id', 'due_date']) if (!b[k]) fe[k] = 'Required';
    if (Object.keys(fe).length) badRequest('Please correct the highlighted fields.', fe);
    const rec: FindingRec = { id: newId('fnd'), source: b.source, severity: b.severity, description: b.description, item_id: b.item_id || null, owner_id: b.owner_id, due_date: b.due_date, remediation: null, evidence_ref: null, closure_status: 'open', closed_at: null };
    lc.findings().unshift(rec);
    notify(rec.owner_id, `Audit finding assigned (${rec.severity})`, rec.description, '/compliance/iso');
    audit(c, 'finding.create', 'finding', rec.id, null, rec);
    return findingDto(rec);
  });
  mock.patch('/compliance/findings/:id', (req) => {
    const c = ctx(req);
    const r = lc.findings().find((x) => x.id === req.params.id);
    if (!r) notFound('Finding');
    if (r.owner_id !== c.employee.id) c.require('compliance.manage');
    if (r.closure_status === 'closed') conflict('INVALID_STATE', 'Closed findings cannot be edited.');
    const before = { ...r };
    const b = req.body ?? {};
    if (b.remediation !== undefined) r.remediation = b.remediation;
    if (b.evidence_ref !== undefined) r.evidence_ref = b.evidence_ref;
    if (b.due_date) r.due_date = b.due_date;
    if (b.owner_id) r.owner_id = b.owner_id;
    if (b.closure_status === 'in_progress' || b.closure_status === 'open') r.closure_status = b.closure_status;
    audit(c, 'finding.update', 'finding', r.id, before, r);
    return findingDto(r);
  });
  mock.post('/compliance/findings/:id/close', (req) => {
    const c = ctx(req);
    c.require('compliance.manage');
    const r = lc.findings().find((x) => x.id === req.params.id);
    if (!r) notFound('Finding');
    if (r.closure_status === 'closed') conflict('INVALID_STATE', 'Already closed.');
    const evidence = req.body?.evidence_ref ?? r.evidence_ref;
    if (!evidence) badRequest('Closure requires evidence.', { evidence_ref: 'Attach closure evidence' });
    if (!(req.body?.remediation ?? r.remediation)) badRequest('Describe the remediation before closing.', { remediation: 'Required' });
    r.evidence_ref = evidence;
    r.remediation = req.body?.remediation ?? r.remediation;
    r.closure_status = 'closed';
    r.closed_at = nowIso();
    r.closed_by = c.employee.id;
    audit(c, 'finding.close', 'finding', r.id);
    return findingDto(r);
  });
}
