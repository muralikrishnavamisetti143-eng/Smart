/**
 * Core HR — FastAPI record shapes and mappers to the frontend types (used by api.ts when VITE_USE_MOCK_API=false).
 * Backend employees are nested (identity / contact / employment / clinical / statutory); the UI is flat.
 */
import { http } from '@/lib/http';
import { addressText, orgDictionaries, type BeAddress, type BeEmployee } from '@/api/beShapes';
import { titleCase } from '@/lib/utils';
import {
  LIFECYCLE_LABEL,
  type ChangeRequest,
  type EmployeeDetail,
  type EmployeeFormValues,
  type EmployeeListItem,
  type EmploymentType,
  type HistoryEvent,
  type ImportResult,
  type LifecycleAction,
  type LifecycleState,
  type OrgChartNode,
  type PostalAddress,
  type WorkPreference,
} from './types';

/** Backend address incl. the optional notes line (contract C). */
type BeAddressFull = BeAddress & { notes?: string | null };

/** Extra employment keys (contract C) not in the shared BeEmployee shape. */
interface BeEmploymentExtra {
  sub_department_id?: string | null;
  category?: string | null;
  job_title?: string | null;
  job_description?: string | null;
  asset_description?: string | null;
  reports_view?: boolean | null;
  work_preference?: WorkPreference | null;
  employee_code?: string | null;
}

const toPostal = (a?: BeAddressFull | string | null): PostalAddress | null => {
  if (!a) return null;
  if (typeof a === 'string') return { line1: a, line2: '', city: '', state: '', postalCode: '', notes: '' };
  return { line1: a.line1 ?? '', line2: a.line2 ?? '', city: a.city ?? '', state: a.state ?? '', postalCode: a.postal_code ?? '', notes: a.notes ?? '' };
};

type Dicts = Awaited<ReturnType<typeof orgDictionaries>>;

export interface BeEmergency {
  name: string;
  relationship?: string | null;
  relation?: string | null;
  phone: string;
}

/** GET /employees/{id} and /employees/me (detail = list + viewer extras). */
export interface BeEmployeeDetail extends BeEmployee {
  full_name?: string;
  version?: number;
  updated_at?: string;
  statutory?: { pan?: string | null; uan?: string | null; pf_no?: string | null; esi_no?: string | null };
  manager?: { id: string; name: string; employee_code?: string | null } | null;
  clinical_access?: EmployeeDetail['clinical_access'];
  allowed_actions?: string[];
  viewer?: EmployeeDetail['viewer'];
  scheduled_changes?: { id: string; action: string; effective_date: string; status: 'scheduled' | 'pending_approval'; data?: Record<string, unknown> }[];
  activation_blockers?: string[];
}

export interface BeChangeRequest {
  id: string;
  employee_id: string;
  changes: Record<string, unknown>;
  before?: Record<string, unknown>;
  reason?: string | null;
  status: 'pending' | 'approved' | 'rejected';
  created_at: string;
  decided_at?: string | null;
  decision_reason?: string | null;
  decided_by_name?: string | null;
  employee?: { id: string; name: string; employee_code?: string | null; department?: string | null } | null;
}

export interface BeHistory {
  id: string;
  employee_id: string;
  event_type: string;
  from: unknown;
  to: unknown;
  effective_date?: string | null;
  reason?: string | null;
  actor_name?: string;
  timestamp: string;
}

export interface BeChartNode {
  id: string;
  employee_code?: string | null;
  name: string;
  designation?: string | null;
  department_id?: string | null;
  reports: BeChartNode[];
}

export interface BeImportReport {
  total: number;
  valid: number;
  imported: number;
  rejected: { row: number; errors: string[] }[];
  rows?: { row: number; name: string; status: 'valid' | 'error'; messages: string[] }[];
}

const emergencyOf = (e: BeEmployee) => ((e.contact?.emergency ?? []) as BeEmergency[])[0];

function staffCategory(e: BeEmployee, d: Dicts): EmployeeListItem['staff_category'] {
  if (d.desig.get(e.employment?.designation_id)?.is_clinical) return 'clinical';
  return d.dept.get(e.employment?.department_id)?.type === 'support' ? 'support' : 'non_clinical';
}

export function toListItem(e: BeEmployee, d: Dicts): EmployeeListItem {
  const emp = e.employment ?? ({} as BeEmployee['employment']);
  return {
    id: e.id,
    employee_code: e.employee_code ?? null,
    full_name: (e.full_name as string | undefined) || [e.identity?.first_name, e.identity?.middle_name, e.identity?.last_name].filter(Boolean).join(' '),
    photo_url: null,
    designation: d.desig.get(emp.designation_id)?.name ?? '—',
    department: d.dept.get(emp.department_id)?.name ?? '—',
    department_id: emp.department_id,
    facility: d.fac.get(emp.facility_id)?.name ?? '—',
    facility_id: emp.facility_id,
    employment_type: emp.type as EmploymentType,
    lifecycle_state: e.lifecycle_state as LifecycleState,
    work_email: e.contact?.official_email ?? '',
    phone: e.contact?.personal_phone ?? e.contact?.official_phone ?? '',
    date_of_joining: emp.doj,
    staff_category: staffCategory(e, d),
  };
}

const qualificationsText = (q: unknown) =>
  Array.isArray(q) ? q.map((x) => (typeof x === 'string' ? x : (x as Record<string, string>)?.name ?? (x as Record<string, string>)?.degree ?? '')).filter(Boolean).join(', ') : (q as string | undefined);

function scheduledSummary(s: NonNullable<BeEmployeeDetail['scheduled_changes']>[number], d: Dicts) {
  const data = s.data ?? {};
  const parts: string[] = [];
  if (data.department_id) parts.push(`to ${d.dept.get(data.department_id as string)?.name ?? 'new department'}`);
  if (data.facility_id && data.facility_id !== undefined && s.action === 'transfer') parts.push(`at ${d.fac.get(data.facility_id as string)?.name ?? 'facility'}`);
  if (data.designation_id) parts.push(`as ${d.desig.get(data.designation_id as string)?.name ?? 'new designation'}`);
  if (data.grade_id) parts.push(`grade ${d.grade.get(data.grade_id as string)?.code ?? ''}`.trim());
  const reason = data.reason ? ` — ${data.reason as string}` : '';
  const prefix = s.status === 'pending_approval' ? 'Awaiting HR approval: ' : '';
  return `${prefix}${titleCase(s.action)} ${parts.join(' ')}`.trim() + reason;
}

export function toDetail(e: BeEmployeeDetail, d: Dicts): EmployeeDetail {
  const base = toListItem(e, d);
  const i = e.identity ?? ({} as BeEmployee['identity']);
  const emp = e.employment ?? ({} as BeEmployee['employment']);
  const em = emergencyOf(e);
  const clinical = e.clinical && Object.values(e.clinical).some((v) => (Array.isArray(v) ? v.length : !!v)) ? e.clinical : null;
  const viewer = e.viewer ?? { can_edit_core: false, can_edit_personal: false, can_view_sensitive: false, can_lifecycle: false, lifecycle_initiate_only: false, is_self: false };
  const grade = emp.grade_id ? d.grade.get(emp.grade_id) : undefined;
  const ex = emp as unknown as BeEmploymentExtra;
  const idx = i as unknown as { father_name?: string | null; mother_name?: string | null };
  return {
    ...base,
    fatherName: idx.father_name ?? undefined,
    motherName: idx.mother_name ?? undefined,
    category: ex.category ?? undefined,
    subDepartmentId: ex.sub_department_id ?? null,
    jobTitle: ex.job_title || d.desig.get(emp.designation_id)?.name || undefined,
    jobDescription: ex.job_description ?? undefined,
    assetDescription: ex.asset_description ?? undefined,
    reportsView: !!ex.reports_view,
    workPreference: ex.work_preference ?? null,
    employeeCode: e.employee_code ?? ex.employee_code ?? null,
    presentAddress: toPostal(e.contact?.present_address as BeAddressFull | string | undefined),
    permanentAddress: toPostal(e.contact?.permanent_address as BeAddressFull | string | undefined),
    statutory: viewer.can_view_sensitive && e.statutory ? { pan: e.statutory.pan ?? null, uan: e.statutory.uan ?? null, pfNo: e.statutory.pf_no ?? null, esiNo: e.statutory.esi_no ?? null } : null,
    title: i.title,
    first_name: i.first_name,
    middle_name: i.middle_name,
    last_name: i.last_name ?? '',
    gender: (i.gender ?? 'other') as EmployeeDetail['gender'],
    dob: i.dob ?? null,
    blood_group: i.blood_group,
    nationality: i.nationality,
    marital_status: i.marital_status,
    national_id_masked: i.national_id ?? null,
    personal_email: e.contact?.personal_email,
    official_phone: e.contact?.official_phone,
    present_address: addressText(e.contact?.present_address),
    permanent_address: addressText(e.contact?.permanent_address),
    emergency_contact: em ? { name: em.name, relation: em.relationship ?? em.relation ?? undefined, phone: em.phone } : undefined,
    designation_id: emp.designation_id,
    grade_id: emp.grade_id ?? '',
    grade: grade ? `${grade.code} — ${grade.name}` : undefined,
    reporting_manager_id: emp.manager_id ?? null,
    reporting_manager: e.manager ? { id: e.manager.id, name: e.manager.name, employee_code: e.manager.employee_code ?? '' } : null,
    work_location: emp.work_location,
    probation_end_date: emp.probation_end ?? null,
    confirmation_date: emp.confirmation_date ?? null,
    notice_period_days: (emp as Record<string, unknown>).notice_days as number | undefined,
    clinical: clinical
      ? { registration_no: clinical.registration_no, council: clinical.council, specialisation: clinical.specialisation, qualifications: qualificationsText(clinical.qualifications) }
      : null,
    clinical_access: e.clinical_access ?? 'not_applicable',
    payroll_refs:
      viewer.can_view_sensitive && e.statutory
        ? { grade_band: grade?.band ?? undefined, bank_account_masked: null, pan_masked: e.statutory.pan ?? null, pf_no: e.statutory.pf_no ?? null, esi_no: e.statutory.esi_no ?? null }
        : null,
    scheduled_changes: (e.scheduled_changes ?? []).map((s) => ({ id: s.id, action: s.action as LifecycleAction, effective_date: s.effective_date, status: s.status, summary: scheduledSummary(s, d) })),
    allowed_actions: (e.allowed_actions ?? []) as LifecycleAction[],
    viewer,
    version: e.version ?? 1,
    updated_at: e.updated_at ?? '',
  };
}

export async function fetchDetail(path: string): Promise<EmployeeDetail> {
  const [{ data }, d] = await Promise.all([http.get<BeEmployeeDetail>(path), orgDictionaries()]);
  return toDetail(data, d);
}

/* ---------------- activation ---------------- */

const BLOCKER_LABEL: Record<string, string> = {
  'identity.first_name': 'First name',
  'identity.dob': 'Date of birth',
  'identity.gender': 'Gender',
  'employment.facility_id': 'Facility',
  'employment.department_id': 'Department',
  'employment.designation_id': 'Designation',
  'employment.grade_id': 'Grade',
  'employment.type': 'Employment type',
  'employment.doj': 'Date of joining',
  'employment.manager_id': 'Reporting manager',
  'contact.phone': 'A phone number',
  'contact.emergency': 'Emergency contact',
  'clinical.registration_no': 'Clinical registration number',
};

export const blockerText = (b: string) =>
  BLOCKER_LABEL[b] ??
  b
    .replace(/^contact\.email.*/, 'An email address (needed for the self-service login)')
    .replace(/^credential: verified registration\/licence.*/, 'Verified council registration / licence (clinical gate)')
    .replace(/^document: (.*)$/, 'Document: $1');

/* ---------------- form <-> nested body ---------------- */

const blank = (v?: string | null) => (v === undefined || v === null || String(v).trim() === '' ? undefined : String(v).trim());
const addr = (v?: string) => (blank(v) ? ({ line1: v!.trim() } as BeAddress) : undefined);
const clean = <T extends Record<string, unknown>>(o: T) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>;

const ADDRESS_KEYS = ['line1', 'line2', 'city', 'state', 'postal_code', 'notes'] as const;

/** Structured address from the form; undefined when every part is blank. */
function structuredAddress(p: { line1?: string; line2?: string; city?: string; state?: string; postal_code?: string; notes?: string }): BeAddressFull | undefined {
  const a = clean({ line1: blank(p.line1), line2: blank(p.line2), city: blank(p.city), state: blank(p.state), postal_code: blank(p.postal_code), notes: blank(p.notes) });
  return Object.keys(a).length ? (a as BeAddressFull) : undefined;
}

function addresses(v: EmployeeFormValues) {
  const present =
    structuredAddress({ line1: v.present_line1, line2: v.present_line2, city: v.present_city, state: v.present_state, postal_code: v.present_postal_code, notes: v.present_notes }) ??
    addr(v.present_address);
  let permanent: BeAddressFull | undefined;
  if (v.permanent_same) {
    if (present) {
      const { notes: _notes, ...rest } = present as BeAddressFull;
      permanent = rest;
    }
  } else {
    permanent =
      structuredAddress({ line1: v.permanent_line1, line2: v.permanent_line2, city: v.permanent_city, state: v.permanent_state, postal_code: v.permanent_postal_code }) ??
      addr(v.permanent_address);
  }
  return { present, permanent };
}

const upper = (s?: string) => blank(s)?.toUpperCase().replace(/\s+/g, '');

export function toBeSections(v: EmployeeFormValues) {
  const { present, permanent } = addresses(v);
  const statutory = clean({ pan: upper(v.pan), uan: blank(v.uan)?.replace(/\s+/g, ''), pf_no: upper(v.pf_no), esi_no: blank(v.esi_no)?.replace(/\s+/g, '') });
  const qualifications = blank(v.qualifications)
    ?.split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((name) => ({ name }));
  const clinical = clean({ registration_no: blank(v.registration_no), council: blank(v.council), specialisation: blank(v.specialisation), qualifications });
  return {
    identity: clean({
      title: blank(v.title),
      first_name: blank(v.first_name),
      middle_name: blank(v.middle_name),
      last_name: blank(v.last_name),
      dob: blank(v.dob),
      gender: blank(v.gender),
      blood_group: blank(v.blood_group),
      nationality: blank(v.nationality),
      marital_status: blank(v.marital_status),
      national_id: blank(v.national_id)?.replace(/\s+/g, ''),
      father_name: blank(v.father_name),
      mother_name: blank(v.mother_name),
    }),
    contact: clean({
      personal_phone: blank(v.phone),
      official_phone: blank(v.official_phone),
      personal_email: blank(v.personal_email),
      official_email: blank(v.work_email),
      present_address: present,
      permanent_address: permanent,
      emergency: blank(v.emergency_name) ? [clean({ name: v.emergency_name.trim(), relationship: blank(v.emergency_relation), phone: v.emergency_phone?.trim() })] : undefined,
    }),
    employment: clean({
      facility_id: blank(v.facility_id),
      department_id: blank(v.department_id),
      designation_id: blank(v.designation_id),
      grade_id: blank(v.grade_id),
      type: blank(v.employment_type),
      doj: blank(v.date_of_joining),
      manager_id: blank(v.reporting_manager_id),
      probation_months: blank(v.probation_months) ? Number(v.probation_months) : undefined,
      notice_days: blank(v.notice_period_days) ? Number(v.notice_period_days) : undefined,
      sub_department_id: blank(v.sub_department_id),
      category: blank(v.category),
      job_title: blank(v.job_title),
      job_description: blank(v.job_description),
      asset_description: blank(v.asset_description),
      reports_view: v.reports_view === undefined ? undefined : !!v.reports_view,
      work_preference: blank(v.work_preference),
      employee_code: upper(v.employee_code),
    }),
    clinical: Object.keys(clinical).length ? clinical : undefined,
    statutory: Object.keys(statutory).length ? statutory : undefined,
  };
}

/** Fields that may be emptied on edit: sent as null when the stored value is set and the form is blank. */
const CLEARABLE: Record<string, string[]> = {
  identity: ['middle_name', 'father_name', 'mother_name'],
  contact: ['official_phone'],
  employment: ['sub_department_id', 'job_title', 'job_description', 'asset_description'],
};

/** Body for POST /employees. */
export function toCreateBody(v: EmployeeFormValues, overrideReason?: string) {
  const s = toBeSections(v);
  return clean({ ...s, override_duplicate_reason: overrideReason });
}

const isAddress = (x: unknown) => !!x && typeof x === 'object' && !Array.isArray(x) && ADDRESS_KEYS.some((k) => k in (x as object));
const same = (a: unknown, b: unknown) => {
  const anyAddress = isAddress(a) || isAddress(b);
  const norm = (x: unknown) => {
    if (anyAddress && (typeof x === 'string' || isAddress(x))) {
      const o = (typeof x === 'string' ? { line1: x } : x) as Record<string, unknown>;
      return Object.fromEntries(ADDRESS_KEYS.map((k) => [k, (o[k] as string) || null]));
    }
    return x ?? null;
  };
  if (Array.isArray(a) || Array.isArray(b)) {
    const pick = (l: unknown) => ((l as BeEmergency[] | undefined) ?? []).map((x) => [x.name, x.relationship ?? x.relation ?? null, x.phone]);
    return JSON.stringify(pick(a)) === JSON.stringify(pick(b));
  }
  return JSON.stringify(norm(a)) === JSON.stringify(norm(b));
};

/** Body for PATCH /employees/{id}: only the changed fields, grouped by section (core sections need HR rights). */
export function toPatchBody(v: EmployeeFormValues, current: BeEmployeeDetail) {
  const next = toBeSections(v);
  const out: Record<string, unknown> = {};
  (['identity', 'contact', 'employment', 'clinical', 'statutory'] as const).forEach((section) => {
    const want = (next[section] ?? {}) as Record<string, unknown>;
    const have = ((current as Record<string, unknown>)[section] ?? {}) as Record<string, unknown>;
    const diff: Record<string, unknown> = {};
    (CLEARABLE[section] ?? []).forEach((k) => {
      if (want[k] === undefined && have[k] !== undefined && have[k] !== null && have[k] !== '') diff[k] = null;
    });
    Object.entries(want).forEach(([k, val]) => {
      if (section === 'employment' && (k === 'probation_months' || k === 'employee_code')) return; // set at creation only
      if (section === 'clinical' && k === 'qualifications') {
        if (qualificationsText(val) !== qualificationsText(have[k])) diff[k] = val;
        return;
      }
      if (!same(val, have[k])) diff[k] = val;
    });
    if (Object.keys(diff).length) out[section] = diff;
  });
  return out;
}

/* ---------------- history ---------------- */

const KEY_LABEL: Record<string, string> = {
  state: 'State',
  lifecycle_state: 'State',
  facility_id: 'Facility',
  department_id: 'Department',
  designation_id: 'Designation',
  grade_id: 'Grade',
  manager_id: 'Manager',
  probation_end: 'Probation end',
  confirmation_date: 'Confirmation date',
};

function valueText(key: string, v: unknown, d: Dicts): string {
  if (v === null || v === undefined || v === '') return '—';
  if (typeof v === 'string') {
    if (key.endsWith('facility_id')) return d.fac.get(v)?.name ?? v;
    if (key.endsWith('department_id')) return d.dept.get(v)?.name ?? v;
    if (key.endsWith('designation_id')) return d.desig.get(v)?.name ?? v;
    if (key.endsWith('grade_id')) return d.grade.get(v)?.code ?? v;
    if (key.endsWith('manager_id')) return 'changed';
    return LIFECYCLE_LABEL[v as LifecycleState] ?? v;
  }
  if (Array.isArray(v)) return v.map((x) => (x && typeof x === 'object' ? (x as BeEmergency).name ?? JSON.stringify(x) : String(x))).join(', ');
  if (typeof v === 'object' && 'line1' in (v as object)) return addressText(v as BeAddress);
  return typeof v === 'object' ? JSON.stringify(v) : String(v);
}

export function historyText(v: unknown, d: Dicts): string | null {
  if (v === null || v === undefined) return null;
  if (typeof v !== 'object' || Array.isArray(v)) return valueText('', v, d);
  const parts = Object.entries(v as Record<string, unknown>)
    .filter(([k]) => !/(_enc|_hash|updated_at|updated_by|last4)$/.test(k))
    .map(([k, val]) => {
      const leaf = k.split('.').pop()!;
      return `${KEY_LABEL[leaf] ?? titleCase(leaf.replace(/_/g, ' '))}: ${valueText(leaf, val, d)}`;
    });
  return parts.length ? parts.join(', ') : null;
}

export const toHistory = (h: BeHistory, d: Dicts, status: HistoryEvent['status'] = 'applied'): HistoryEvent => ({
  id: h.id,
  employee_id: h.employee_id,
  event_type: h.event_type,
  from: historyText(h.from, d),
  to: historyText(h.to, d),
  effective_date: h.effective_date ?? h.timestamp?.slice(0, 10),
  reason: h.reason ?? undefined,
  actor_name: h.actor_name || 'System',
  timestamp: h.timestamp,
  status,
});

/* ---------------- change requests ---------------- */

const CR_LABEL: Record<string, string> = {
  'contact.personal_phone': 'Personal phone',
  'contact.personal_email': 'Personal email',
  'contact.present_address': 'Present address',
  'contact.permanent_address': 'Permanent address',
  'contact.emergency': 'Emergency contact',
  'identity.marital_status': 'Marital status',
  'identity.blood_group': 'Blood group',
  'identity.title': 'Title',
  'identity.first_name': 'First name',
  'identity.middle_name': 'Middle name',
  'identity.last_name': 'Last name',
  'identity.nationality': 'Nationality',
  'identity.photo_file_id': 'Photo',
};

function crValue(v: unknown): string | null {
  if (v === null || v === undefined || v === '') return null;
  if (Array.isArray(v)) return (v as BeEmergency[]).map((x) => `${x.name}${x.relationship ? ` (${x.relationship})` : ''} · ${x.phone}`).join('; ');
  if (typeof v === 'object') return 'line1' in (v as object) ? addressText(v as BeAddress) : JSON.stringify(v);
  return String(v);
}

export const toChangeRequest = (r: BeChangeRequest): ChangeRequest => ({
  id: r.id,
  employee_id: r.employee_id,
  employee: r.employee ? { id: r.employee.id, name: r.employee.name, employee_code: r.employee.employee_code ?? '', department: r.employee.department ?? undefined } : null,
  changes: Object.entries(r.changes ?? {}).map(([field, val]) => ({
    field,
    label: CR_LABEL[field] ?? titleCase(field.split('.').pop()!.replace(/_/g, ' ')),
    old_value: crValue(r.before?.[field]),
    new_value: crValue(val) ?? '—',
  })),
  reason: r.reason ?? undefined,
  status: r.status,
  decided_by_name: r.decided_by_name ?? undefined,
  decision_reason: r.decision_reason ?? undefined,
  created_at: r.created_at,
  decided_at: r.decided_at ?? undefined,
});

/** Self-service modal keys (flat, mock-shaped) → backend dotted fields. */
export function toBeChanges(changes: Record<string, string>, current: BeEmployee): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const simple: Record<string, string> = {
    phone: 'contact.personal_phone',
    personal_email: 'contact.personal_email',
    marital_status: 'identity.marital_status',
    blood_group: 'identity.blood_group',
  };
  let emergency: BeEmergency | null = null;
  Object.entries(changes).forEach(([k, v]) => {
    if (simple[k]) out[simple[k]!] = v || null;
    else if (k === 'present_address' || k === 'permanent_address') out[`contact.${k}`] = v ? { line1: v } : null;
    else if (k.startsWith('emergency_contact.')) {
      const cur = emergencyOf(current);
      emergency ??= { name: cur?.name ?? '', relationship: cur?.relationship ?? cur?.relation ?? null, phone: cur?.phone ?? '' };
      const f = k.split('.')[1]!;
      if (f === 'relation') emergency.relationship = v || null;
      else (emergency as unknown as Record<string, string>)[f] = v;
    }
  });
  if (emergency) {
    const rest = ((current.contact?.emergency ?? []) as BeEmergency[]).slice(1);
    out['contact.emergency'] = [emergency, ...rest];
  }
  return out;
}

/* ---------------- org chart & import ---------------- */

export const toChartNode = (n: BeChartNode, d: Dicts): OrgChartNode => ({
  id: n.id,
  name: n.name,
  employee_code: n.employee_code ?? '',
  designation: n.designation ?? '—',
  department: (n.department_id && d.dept.get(n.department_id)?.name) || '—',
  reports: n.reports.map((r) => toChartNode(r, d)),
});

export const toImportResult = (r: BeImportReport, mode: 'dry_run' | 'commit'): ImportResult => ({
  mode,
  total: r.total,
  valid: r.valid,
  errors: r.rejected.length,
  warnings: 0,
  rows: r.rows ?? r.rejected.map((x) => ({ row: x.row, name: '—', status: 'error' as const, messages: x.errors })),
  committed: mode === 'commit' ? r.imported : undefined,
});
