/**
 * Core HR mock API (Module 1). Owns the Employee Master and org-structure endpoints
 * that every other module reads: /employees*, /org/*, /change-requests*.
 */
import { mock, paginate, textMatch, notFound, badRequest, conflict, MockError, forbidden } from '@/lib/mock/adapter';
import { db, newId, nowIso } from '@/lib/mock/db';
import { col, ctx, inScope, empById, audit, notify, createApproval, onApprovalDecision, provisionLogin, type Ctx, type Emp } from '@/lib/mock/shared';
import type { LifecycleAction, LifecycleState } from './types';

/* ---------------- state helpers ---------------- */

const STATUS_TO_LIFECYCLE: Record<string, LifecycleState> = {
  active: 'confirmed',
  confirmed: 'confirmed',
  probation: 'probation',
  notice: 'on_notice',
  on_notice: 'on_notice',
  suspended: 'suspended',
  exited: 'separated',
  separated: 'separated',
  pre_joining: 'pre_boarding',
  pre_boarding: 'pre_boarding',
};

/** Legacy `status` other modules filter on (active/probation/notice/suspended/exited/pre_joining). */
const LIFECYCLE_TO_STATUS: Record<LifecycleState, string> = {
  pre_boarding: 'pre_joining',
  probation: 'probation',
  confirmed: 'active',
  on_notice: 'notice',
  suspended: 'suspended',
  separated: 'exited',
};

export const lifecycleOf = (e: Emp): LifecycleState => STATUS_TO_LIFECYCLE[e.lifecycle_state] ?? STATUS_TO_LIFECYCLE[e.status] ?? 'confirmed';

/** Authoritative transition table (Core HR spec §5). */
const TRANSITIONS: Record<LifecycleAction, { from: LifecycleState[]; to: LifecycleState | 'same' }> = {
  confirm: { from: ['probation'], to: 'confirmed' },
  extend_probation: { from: ['probation'], to: 'probation' },
  transfer: { from: ['probation', 'confirmed'], to: 'same' },
  promote: { from: ['probation', 'confirmed'], to: 'same' },
  suspend: { from: ['confirmed'], to: 'suspended' },
  reinstate: { from: ['suspended'], to: 'confirmed' },
  resign: { from: ['probation', 'confirmed'], to: 'on_notice' },
  withdraw_resignation: { from: ['on_notice'], to: 'confirmed' },
  exit_complete: { from: ['on_notice'], to: 'separated' },
  terminate: { from: ['probation', 'confirmed'], to: 'separated' },
  rehire: { from: ['separated'], to: 'probation' },
};

const HR_ROLES = ['super_admin', 'hr_manager', 'hr_executive'];
const CORE_EDIT_ROLES = ['super_admin', 'hr_manager'];

function allowedActions(c: Ctx, e: Emp): LifecycleAction[] {
  const state = lifecycleOf(e);
  const isHr = HR_ROLES.includes(c.role);
  const isHead = c.role === 'department_head' && inScope(c, e) && e.id !== c.employee.id;
  if (!isHr && !isHead) return [];
  return (Object.keys(TRANSITIONS) as LifecycleAction[]).filter((a) => {
    if (!TRANSITIONS[a].from.includes(state)) return false;
    if (isHead && !['transfer', 'confirm', 'extend_probation'].includes(a)) return false;
    return true;
  });
}

/* ---------------- shape helpers ---------------- */

const dep = (id?: string) => col.departments().find((d) => d.id === id);
const fac = (id?: string) => col.facilities().find((d) => d.id === id);
const des = (id?: string) => col.designations().find((d) => d.id === id);
const grd = (id?: string) => col.grades().find((d) => d.id === id);

function listItem(e: Emp) {
  return {
    id: e.id,
    employee_code: e.employee_code,
    full_name: e.full_name,
    photo_url: e.photo_url,
    designation: des(e.designation_id)?.name ?? '—',
    department: dep(e.department_id)?.name ?? '—',
    department_id: e.department_id,
    facility: fac(e.facility_id)?.name ?? '—',
    facility_id: e.facility_id,
    employment_type: e.employment_type,
    lifecycle_state: lifecycleOf(e),
    work_email: e.work_email,
    phone: e.phone,
    date_of_joining: e.date_of_joining,
    staff_category: e.staff_category,
  };
}

const extra = () => db.collection<any>('corehr_employee_extra', () => []);
const getExtra = (id: string) => {
  let x = extra().find((r) => r.id === id);
  if (!x) {
    const e = empById(id);
    const n = Number(id.replace(/\D/g, '')) || 1;
    x = {
      id,
      version: 1,
      clinical: e?.staff_category === 'clinical' && e?.cadre !== 'technician'
        ? { registration_no: `${e?.cadre === 'doctor' ? 'KMC' : 'KNC'}-${20000 + n * 113}`, council: e?.cadre === 'doctor' ? 'Karnataka Medical Council' : 'Karnataka Nursing Council', specialisation: e?.cadre === 'doctor' ? ['Emergency Medicine', 'General Surgery', 'Anaesthesiology', 'Internal Medicine'][n % 4] : 'Critical Care Nursing', qualifications: e?.cadre === 'doctor' ? 'MBBS, MD' : 'B.Sc Nursing' }
        : null,
      payroll_refs: { grade_band: e?.grade_code, bank_account: `5010${String(10000000 + n * 7919).slice(0, 8)}`, pan: `ABCPK${String(1000 + n).slice(-4)}L`, pf_no: `KA/BLR/${100000 + n}`, esi_no: e?.grade_code?.startsWith('S') ? `5100${100000 + n}` : null },
      compliance: { background_check: n % 9 === 0 ? 'pending' : 'cleared', document_checklist: n % 7 === 0 ? 'incomplete' : 'complete' },
      national_id: `${4000 + n}${String(5000 + n * 31)}${String(1000 + n * 37).slice(-4)}`,
      official_phone: `+91 80 4${String(1000000 + n * 211).slice(0, 7)}`,
    };
    extra().push(x);
  }
  return x;
};

const maskTail = (v?: string | null, n = 4) => (v ? `${'•'.repeat(Math.max(4, v.length - n))}${v.slice(-n)}` : null);

function detail(c: Ctx, e: Emp) {
  const x = getExtra(e.id);
  const isSelf = e.id === c.employee.id;
  const canSensitiveFull = ['super_admin', 'hr_manager'].includes(c.role);
  const canSensitiveMasked = canSensitiveFull || c.role === 'hr_executive' || isSelf;
  const mgr = empById(e.reporting_manager_id);
  const scheduled = history().filter((h) => h.employee_id === e.id && h.status === 'scheduled');
  return {
    ...listItem(e),
    first_name: e.first_name,
    last_name: e.last_name,
    middle_name: (e as any).middle_name,
    title: (e as any).title,
    gender: e.gender,
    dob: e.dob,
    blood_group: e.blood_group,
    nationality: e.nationality,
    marital_status: e.marital_status,
    national_id_masked: canSensitiveMasked ? maskTail(x.national_id) : null,
    personal_email: e.personal_email,
    official_phone: x.official_phone,
    present_address: e.present_address,
    permanent_address: e.permanent_address,
    emergency_contact: e.emergency_contact,
    designation_id: e.designation_id,
    grade_id: e.grade_id,
    grade: grd(e.grade_id)?.name,
    reporting_manager_id: e.reporting_manager_id,
    reporting_manager: mgr ? { id: mgr.id, name: mgr.full_name, employee_code: mgr.employee_code } : null,
    work_location: fac(e.work_location)?.name ?? e.work_location,
    probation_end_date: e.probation_end_date,
    confirmation_date: e.confirmation_date,
    notice_period_days: e.notice_period_days,
    clinical: x.clinical,
    clinical_access: e.clinical_access,
    payroll_refs: canSensitiveMasked
      ? {
          grade_band: x.payroll_refs?.grade_band,
          bank_account_masked: maskTail(x.payroll_refs?.bank_account),
          pan_masked: maskTail(x.payroll_refs?.pan),
          pf_no: canSensitiveFull || isSelf ? x.payroll_refs?.pf_no : maskTail(x.payroll_refs?.pf_no),
          esi_no: x.payroll_refs?.esi_no ? (canSensitiveFull || isSelf ? x.payroll_refs.esi_no : maskTail(x.payroll_refs.esi_no)) : null,
        }
      : null,
    compliance: HR_ROLES.includes(c.role) ? x.compliance : undefined,
    scheduled_changes: scheduled.map((h) => ({ id: h.id, action: h.event_type, effective_date: h.effective_date, summary: `${h.event_type}: ${h.from ?? ''} → ${h.to ?? ''}` })),
    allowed_actions: allowedActions(c, e),
    viewer: {
      can_edit_core: CORE_EDIT_ROLES.includes(c.role),
      can_edit_personal: HR_ROLES.includes(c.role),
      can_view_sensitive: canSensitiveMasked,
      can_lifecycle: allowedActions(c, e).length > 0,
      lifecycle_initiate_only: c.role === 'hr_executive' || c.role === 'department_head',
      is_self: isSelf,
    },
    version: x.version,
    updated_at: e.updated_at,
  };
}

/* ---------------- history & change requests ---------------- */

const history = () =>
  db.collection<any>('corehr_history', () => {
    const rows: any[] = [];
    col.employees().forEach((e) => {
      rows.push({ id: newId('his'), employee_id: e.id, event_type: 'joined', from: null, to: dep(e.department_id)?.name, effective_date: e.date_of_joining, reason: 'New hire', actor_name: 'Ananya Rao', timestamp: `${e.date_of_joining}T05:00:00Z`, status: 'applied' });
      if (e.status === 'active' && e.confirmation_date) rows.push({ id: newId('his'), employee_id: e.id, event_type: 'confirmed', from: 'Probation', to: 'Confirmed', effective_date: e.confirmation_date, actor_name: 'Ananya Rao', timestamp: `${e.confirmation_date}T05:00:00Z`, status: 'applied' });
    });
    rows.push({ id: newId('his'), employee_id: 'emp_008', event_type: 'transfer', from: 'General Ward', to: 'Intensive Care Unit', effective_date: '2023-04-01', reason: 'ICU staffing', actor_name: 'Ananya Rao', timestamp: '2023-03-20T05:00:00Z', status: 'applied' });
    rows.push({ id: newId('his'), employee_id: 'emp_022', event_type: 'resign', from: 'Confirmed', to: 'On notice', effective_date: '2026-11-15', reason: 'Relocating', actor_name: 'Ananya Rao', timestamp: '2026-11-15T05:00:00Z', status: 'applied' });
    rows.push({ id: newId('his'), employee_id: 'emp_030', event_type: 'suspend', from: 'Confirmed', to: 'Suspended', effective_date: '2026-11-25', reason: 'Pending inquiry', actor_name: 'Ananya Rao', timestamp: '2026-11-25T05:00:00Z', status: 'applied' });
    rows.push({ id: newId('his'), employee_id: 'emp_011', event_type: 'promote', from: 'Staff Nurse (N2)', to: 'Charge Nurse (N1)', effective_date: '2027-01-01', reason: 'Annual appraisal outcome', actor_name: 'Ananya Rao', timestamp: '2026-11-28T05:00:00Z', status: 'scheduled' });
    return rows;
  });

const changeRequests = () =>
  db.collection<any>('corehr_change_requests', () => {
    const now = new Date(Date.now() - 26 * 3600_000).toISOString();
    return [
      { id: 'chr_1', employee_id: 'emp_008', changes: [{ field: 'present_address', label: 'Present address', old_value: '17, Koramangala, Bengaluru', new_value: '42, 5th Cross, HSR Layout, Bengaluru 560102' }, { field: 'phone', label: 'Personal phone', old_value: '+91 9845010968', new_value: '+91 9845099120' }], reason: 'Moved house', status: 'pending', created_at: now },
      { id: 'chr_2', employee_id: 'emp_017', changes: [{ field: 'emergency_contact.phone', label: 'Emergency contact phone', old_value: '+91 9731016949', new_value: '+91 9731088772' }], reason: 'Updated number', status: 'approved', decided_by_name: 'Ananya Rao', created_at: '2026-11-10T06:00:00Z', decided_at: '2026-11-10T09:00:00Z' },
    ];
  });

const SELF_EDITABLE: Record<string, string> = {
  phone: 'Personal phone',
  personal_email: 'Personal email',
  present_address: 'Present address',
  permanent_address: 'Permanent address',
  'emergency_contact.name': 'Emergency contact name',
  'emergency_contact.relation': 'Emergency contact relation',
  'emergency_contact.phone': 'Emergency contact phone',
  marital_status: 'Marital status',
  blood_group: 'Blood group',
};

function readField(e: any, path: string) {
  return path.split('.').reduce((o, k) => (o ? o[k] : undefined), e) ?? null;
}
function writeField(e: any, path: string, v: unknown) {
  const keys = path.split('.');
  let o = e;
  keys.slice(0, -1).forEach((k) => (o = o[k] ??= {}));
  o[keys.at(-1)!] = v;
}

function crView(r: any) {
  const e = empById(r.employee_id);
  return { ...r, employee: e ? { id: e.id, name: e.full_name, employee_code: e.employee_code, department: dep(e.department_id)?.name } : null };
}

/* ---------------- validation ---------------- */

function validateEmployee(body: any, isCreate: boolean) {
  const fe: Record<string, string> = {};
  const req = ['first_name', 'last_name', 'dob', 'gender', 'facility_id', 'department_id', 'designation_id', 'grade_id', 'employment_type', 'date_of_joining'];
  if (isCreate) req.forEach((k) => !body[k] && (fe[k] = 'Required'));
  if (isCreate && !body.phone) fe.phone = 'At least one phone number is required';
  if (isCreate && (!body.emergency_name || !body.emergency_phone)) fe.emergency_name = 'Emergency contact is required';
  if (body.department_id && body.facility_id && dep(body.department_id)?.facility_id !== body.facility_id) fe.department_id = 'Department does not belong to the selected facility';
  if (body.reporting_manager_id) {
    const m = empById(body.reporting_manager_id);
    if (!m || ['exited', 'suspended'].includes(m.status)) fe.reporting_manager_id = 'Manager must be an active employee';
  }
  if (body.dob && new Date(body.dob) > new Date(Date.now() - 16 * 365 * 86400_000)) fe.dob = 'Employee must be at least 16 years old';
  if (Object.keys(fe).length) badRequest('Please correct the highlighted fields.', fe);
}

function managerCycle(empId: string, managerId: string | null | undefined) {
  let cur = managerId;
  const seen = new Set<string>();
  while (cur) {
    if (cur === empId) return true;
    if (seen.has(cur)) return true;
    seen.add(cur);
    cur = empById(cur)?.reporting_manager_id ?? null;
  }
  return false;
}

function nextCode(facilityId: string) {
  const f = fac(facilityId);
  const max = col.employees().reduce((m, e) => Math.max(m, Number(e.employee_code?.split('-')[1] ?? 0)), 0);
  return `${f?.code ?? 'EMP'}-${String(max + 1).padStart(4, '0')}`;
}

function activationGaps(e: Emp) {
  const gaps: string[] = [];
  const x = getExtra(e.id);
  if (!e.reporting_manager_id && !['des_cmo', 'des_hrm'].includes(e.designation_id)) gaps.push('Reporting manager is not set');
  if (!e.dob) gaps.push('Date of birth is missing');
  if (x.compliance?.document_checklist !== 'complete') gaps.push('Mandatory documents are incomplete (ID proof, address proof, appointment letter)');
  if (x.compliance?.background_check === 'pending') gaps.push('Background check is pending');
  if (e.staff_category === 'clinical' && e.cadre !== 'technician') {
    if (!x.clinical?.registration_no) gaps.push('Clinical registration number is missing');
    if (x.clinical_verified === false || e.clinical_access === 'pending_verification') gaps.push('Clinical licence / council registration is not yet verified');
  }
  return gaps;
}

/* ---------------- registration ---------------- */

export function registerMock() {
  /* ---------- Org structure ---------- */
  mock.get('/org/facilities', (req) => {
    ctx(req);
    return col.facilities();
  });
  mock.post('/org/facilities', (req) => {
    const c = ctx(req);
    c.require(['org.edit', 'admin.facilities.manage']);
    const b = req.body ?? {};
    if (!b.name || !b.code) badRequest('Name and code are required', { name: !b.name ? 'Required' : '', code: !b.code ? 'Required' : '' });
    if (col.facilities().some((f) => f.code.toLowerCase() === String(b.code).toLowerCase())) conflict('DUPLICATE_CODE', 'A facility with this code already exists.');
    const f = { id: newId('fac'), status: 'active', type: 'hospital', timezone: 'Asia/Kolkata', ...b, created_at: nowIso() };
    db.insert('facilities', f);
    audit(c, 'facility.create', 'facility', f.id, null, f);
    return f;
  });
  mock.patch('/org/facilities/:id', (req) => {
    const c = ctx(req);
    c.require(['org.edit', 'admin.facilities.manage']);
    const f = col.facilities().find((x) => x.id === req.params.id) ?? notFound('Facility');
    if (req.body?.status === 'inactive' && col.employees().some((e) => e.facility_id === f.id && e.status !== 'exited'))
      conflict('REFERENCED_CANNOT_DELETE', 'This facility still has active employees. Reassign them before deactivating.');
    const before = { ...f };
    Object.assign(f, req.body, { updated_at: nowIso() });
    audit(c, 'facility.update', 'facility', f.id, before, f);
    return f;
  });

  mock.get('/org/departments', (req) => {
    ctx(req);
    let rows = col.departments();
    if (req.query.facility_id) rows = rows.filter((d) => d.facility_id === req.query.facility_id);
    return rows.map((d) => ({ ...d, employee_count: col.employees().filter((e) => e.department_id === d.id && e.status !== 'exited').length }));
  });
  mock.post('/org/departments', (req) => {
    const c = ctx(req);
    c.require(['org.edit', 'admin.master.manage']);
    const b = req.body ?? {};
    if (!b.name || !b.code || !b.facility_id) badRequest('Name, code and facility are required');
    if (col.departments().some((d) => d.facility_id === b.facility_id && d.code.toLowerCase() === String(b.code).toLowerCase())) conflict('DUPLICATE_CODE', 'Department code already used in this facility.');
    const d = { id: newId('dep'), status: 'active', clinical: false, head_id: null, parent_department_id: null, type: 'ward', ...b };
    db.insert('departments', d);
    audit(c, 'department.create', 'department', d.id, null, d);
    return d;
  });
  mock.patch('/org/departments/:id', (req) => {
    const c = ctx(req);
    c.require(['org.edit', 'admin.master.manage']);
    const d = col.departments().find((x) => x.id === req.params.id) ?? notFound('Department');
    if (req.body?.status === 'inactive' && col.employees().some((e) => e.department_id === d.id && e.status !== 'exited'))
      conflict('REFERENCED_CANNOT_DELETE', 'Employees are still assigned to this department. Reassign them first.');
    const before = { ...d };
    Object.assign(d, req.body);
    audit(c, 'department.update', 'department', d.id, before, d);
    return d;
  });

  for (const [path, name, key] of [
    ['/org/designations', 'designations', 'designation'],
    ['/org/grades', 'grades', 'grade'],
  ] as const) {
    // Always go through the seeded accessor so the list is never initialised empty.
    const rowsOf = () => (name === 'grades' ? col.grades() : col.designations());
    mock.get(path, (req) => {
      ctx(req);
      return rowsOf();
    });
    mock.post(path, (req) => {
      const c = ctx(req);
      c.require(['org.edit', 'admin.master.manage']);
      const b = req.body ?? {};
      if (!b.name) badRequest('Name is required', { name: 'Required' });
      const rows = rowsOf() as any[];
      if (b.code && rows.some((r) => r.code?.toLowerCase() === String(b.code).toLowerCase())) conflict('DUPLICATE_CODE', 'Code already exists.');
      const r = { id: newId(key.slice(0, 3)), status: 'active', ...b };
      db.insert(name, r);
      audit(c, `${key}.create`, key, r.id, null, r);
      return r;
    });
    mock.patch(`${path}/:id`, (req) => {
      const c = ctx(req);
      c.require(['org.edit', 'admin.master.manage']);
      const r = (rowsOf() as any[]).find((x) => x.id === req.params.id) ?? notFound();
      const field = key === 'grade' ? 'grade_id' : 'designation_id';
      if (req.body?.status === 'inactive' && col.employees().some((e: any) => e[field] === r.id && e.status !== 'exited'))
        conflict('REFERENCED_CANNOT_DELETE', `This ${key} is in use by employees and cannot be deactivated.`);
      Object.assign(r, req.body);
      audit(c, `${key}.update`, key, r.id);
      return r;
    });
  }

  mock.get('/org/chart', (req) => {
    const c = ctx(req);
    c.require(['org.view', 'employee.view']);
    const emps = col.employees().filter((e) => e.status !== 'exited' && (!req.query.facility_id || e.facility_id === req.query.facility_id));
    const ids = new Set(emps.map((e) => e.id));
    const build = (e: Emp): any => ({
      id: e.id,
      name: e.full_name,
      employee_code: e.employee_code,
      designation: des(e.designation_id)?.name,
      department: dep(e.department_id)?.name,
      reports: emps.filter((r) => r.reporting_manager_id === e.id).map(build),
    });
    const root = req.query.root;
    const roots = root ? emps.filter((e) => e.id === root) : emps.filter((e) => !e.reporting_manager_id || !ids.has(e.reporting_manager_id));
    return roots.map(build);
  });

  /* ---------- Employees ---------- */
  mock.get('/employees/options', (req) => {
    const c = ctx(req);
    let rows = col.employees().filter((e) => e.status !== 'exited');
    if (!['super_admin', 'hr_manager', 'hr_executive', 'payroll_officer'].includes(c.role)) rows = rows.filter((e) => inScope(c, e) || c.can('employee.view'));
    if (req.query.department_id) rows = rows.filter((e) => e.department_id === req.query.department_id);
    if (req.query.facility_id) rows = rows.filter((e) => e.facility_id === req.query.facility_id);
    if (req.query.q) rows = rows.filter((e) => textMatch(req.query.q, e.full_name, e.employee_code));
    return paginate(
      rows.map((e) => ({ id: e.id, employee_code: e.employee_code, name: e.full_name, department: dep(e.department_id)?.name, designation: des(e.designation_id)?.name, photo_url: e.photo_url, status: e.status })),
      { ...req.query, page_size: req.query.page_size ?? '50' },
    );
  });

  mock.get('/employees', (req) => {
    const c = ctx(req);
    if (!c.can(['employee.view', 'directory.view'])) forbidden();
    const q = req.query;
    let rows = col.employees().filter((e) => (c.can('employee.view') ? inScope(c, e) || c.scope === 'all' : true));
    if (c.role === 'department_head') rows = rows.filter((e) => e.department_id === c.employee.department_id);
    rows = rows.filter((e) => textMatch(q.q, e.full_name, e.employee_code, e.work_email));
    if (q.facility) rows = rows.filter((e) => e.facility_id === q.facility);
    if (q.department) rows = rows.filter((e) => e.department_id === q.department);
    if (q.designation) rows = rows.filter((e) => e.designation_id === q.designation);
    if (q.type) rows = rows.filter((e) => e.employment_type === q.type);
    if (q.category) rows = rows.filter((e) => e.staff_category === q.category);
    if (q.status) rows = rows.filter((e) => lifecycleOf(e) === q.status);
    else rows = rows.filter((e) => lifecycleOf(e) !== 'separated');
    const sort = q.sort ?? 'full_name';
    const dir = sort.startsWith('-') ? -1 : 1;
    const key = sort.replace('-', '') as keyof Emp;
    rows = [...rows].sort((a, b) => String(a[key] ?? '').localeCompare(String(b[key] ?? '')) * dir);
    return paginate(rows.map(listItem), q);
  });

  mock.get('/employees/stats', (req) => {
    const c = ctx(req);
    c.require('employee.view');
    const rows = col.employees().filter((e) => inScope(c, e) || c.scope === 'all');
    const by = (s: LifecycleState) => rows.filter((e) => lifecycleOf(e) === s).length;
    const soon = rows.filter((e) => e.probation_end_date && new Date(e.probation_end_date).getTime() - Date.now() < 45 * 86400_000).length;
    return {
      total: rows.filter((e) => lifecycleOf(e) !== 'separated').length,
      clinical: rows.filter((e) => e.staff_category === 'clinical' && lifecycleOf(e) !== 'separated').length,
      probation: by('probation'),
      on_notice: by('on_notice'),
      suspended: by('suspended'),
      pre_boarding: by('pre_boarding'),
      probation_due_soon: soon,
      pending_change_requests: changeRequests().filter((r) => r.status === 'pending').length,
    };
  });

  mock.get('/employees/me', (req) => {
    const c = ctx(req);
    return detail(c, c.employee);
  });

  mock.get('/employees/:id', (req) => {
    const c = ctx(req);
    const e = empById(req.params.id) ?? notFound('Employee');
    const self = e.id === c.employee.id;
    if (!self && !(c.can('employee.view') && (inScope(c, e) || c.scope === 'all'))) forbidden('This employee is outside your data scope.');
    return detail(c, e);
  });

  mock.post('/employees', (req) => {
    const c = ctx(req);
    c.require('employee.create');
    const b = req.body ?? {};
    validateEmployee(b, true);
    // Duplicate guard: exact national ID = hard block; name + DOB = warning (override with reason)
    if (b.national_id) {
      const hit = extra().find((x) => x.national_id === b.national_id);
      if (hit) {
        const ex = empById(hit.id);
        throw new MockError(409, 'DUPLICATE_IDENTITY', `An employee with this national ID already exists: ${ex?.full_name} (${ex?.employee_code}).`, { existing_id: hit.id } as any);
      }
    }
    const fuzzy = col.employees().find((e) => e.first_name.toLowerCase() === String(b.first_name).toLowerCase() && e.last_name.toLowerCase() === String(b.last_name).toLowerCase() && e.dob === b.dob);
    if (fuzzy && !b.duplicate_override_reason) {
      throw new MockError(409, 'POSSIBLE_DUPLICATE', `A possible duplicate exists: ${fuzzy.full_name} (${fuzzy.employee_code}, ${lifecycleOf(fuzzy) === 'separated' ? 'separated — consider rehire' : lifecycleOf(fuzzy)}).`, { existing_id: fuzzy.id } as any);
    }
    const d = des(b.designation_id);
    const department = dep(b.department_id);
    const id = newId('emp');
    const e: any = {
      id,
      employee_code: null,
      title: b.title,
      first_name: b.first_name,
      middle_name: b.middle_name,
      last_name: b.last_name,
      full_name: [b.first_name, b.last_name].filter(Boolean).join(' '),
      gender: b.gender,
      dob: b.dob,
      blood_group: b.blood_group,
      marital_status: b.marital_status,
      nationality: b.nationality ?? 'Indian',
      photo_url: null,
      work_email: b.work_email ?? '',
      personal_email: b.personal_email,
      phone: b.phone,
      present_address: b.present_address,
      permanent_address: b.permanent_address,
      emergency_contact: { name: b.emergency_name, relation: b.emergency_relation, phone: b.emergency_phone },
      facility_id: b.facility_id,
      department_id: b.department_id,
      designation_id: b.designation_id,
      grade_id: b.grade_id,
      grade_code: grd(b.grade_id)?.code,
      employment_type: b.employment_type,
      staff_category: d?.clinical ? 'clinical' : department?.type === 'support' ? 'support' : 'non_clinical',
      cadre: d?.cadre,
      date_of_joining: b.date_of_joining,
      probation_end_date: null,
      confirmation_date: null,
      notice_period_days: Number(b.notice_period_days ?? (d?.clinical ? 60 : 30)),
      probation_months: Number(b.probation_months ?? 6),
      reporting_manager_id: b.reporting_manager_id || null,
      work_location: b.facility_id,
      status: 'pre_joining',
      lifecycle_state: 'pre_boarding',
      clinical_access: d?.clinical ? 'pending_verification' : 'not_applicable',
      created_at: nowIso(),
      updated_at: nowIso(),
    };
    col.employees().unshift(e);
    extra().push({
      id,
      version: 1,
      national_id: b.national_id,
      clinical: d?.clinical ? { registration_no: b.registration_no, council: b.council, specialisation: b.specialisation, qualifications: b.qualifications } : null,
      payroll_refs: { grade_band: grd(b.grade_id)?.code },
      compliance: { background_check: 'pending', document_checklist: 'incomplete' },
      clinical_verified: false,
      duplicate_override_reason: b.duplicate_override_reason,
    });
    history().unshift({ id: newId('his'), employee_id: id, event_type: 'created', from: null, to: 'Pre-boarding', effective_date: b.date_of_joining, reason: b.duplicate_override_reason ? `Duplicate override: ${b.duplicate_override_reason}` : 'Record created', actor_name: c.employee.full_name, timestamp: nowIso(), status: 'applied' });
    audit(c, 'employee.create', 'employee', id, null, e);
    return detail(c, e);
  });

  mock.patch('/employees/:id', (req) => {
    const c = ctx(req);
    const e: any = empById(req.params.id) ?? notFound('Employee');
    const x = getExtra(e.id);
    const b = req.body ?? {};
    if (b.version !== undefined && Number(b.version) !== x.version) conflict('VERSION_CONFLICT', 'Someone else updated this employee. Reload to see the latest version.');
    const core = ['facility_id', 'department_id', 'designation_id', 'grade_id', 'employment_type', 'reporting_manager_id', 'date_of_joining'];
    const touchesCore = core.some((k) => k in b && b[k] !== e[k]);
    if (touchesCore && !CORE_EDIT_ROLES.includes(c.role)) forbidden('Only HR Manager or Super Admin can change core employment fields.');
    if (!c.can('employee.edit')) forbidden();
    validateEmployee({ ...e, ...b }, false);
    if (b.reporting_manager_id && managerCycle(e.id, b.reporting_manager_id)) badRequest('This reporting line would create a cycle.', { reporting_manager_id: 'Creates a reporting cycle' });
    const before = { ...e };
    const map: Record<string, string> = { emergency_name: 'emergency_contact.name', emergency_relation: 'emergency_contact.relation', emergency_phone: 'emergency_contact.phone' };
    Object.entries(b).forEach(([k, v]) => {
      if (['version', 'national_id', 'registration_no', 'council', 'specialisation', 'qualifications', 'duplicate_override_reason'].includes(k)) return;
      if (map[k]) writeField(e, map[k]!, v);
      else e[k] = v;
    });
    if (b.first_name || b.last_name) e.full_name = `${e.first_name} ${e.last_name}`;
    if (b.grade_id) e.grade_code = grd(b.grade_id)?.code;
    if (b.designation_id) {
      const d = des(b.designation_id);
      e.cadre = d?.cadre;
      e.staff_category = d?.clinical ? 'clinical' : e.staff_category === 'clinical' ? 'non_clinical' : e.staff_category;
    }
    if (x.clinical || b.registration_no) x.clinical = { ...(x.clinical ?? {}), registration_no: b.registration_no ?? x.clinical?.registration_no, council: b.council ?? x.clinical?.council, specialisation: b.specialisation ?? x.clinical?.specialisation, qualifications: b.qualifications ?? x.clinical?.qualifications };
    if (b.national_id && CORE_EDIT_ROLES.includes(c.role)) x.national_id = b.national_id;
    x.version += 1;
    e.updated_at = nowIso();
    audit(c, 'employee.update', 'employee', e.id, before, e);
    return detail(c, e);
  });

  mock.post('/employees/:id/activate', (req) => {
    const c = ctx(req);
    if (!HR_ROLES.includes(c.role)) forbidden();
    const e: any = empById(req.params.id) ?? notFound('Employee');
    if (lifecycleOf(e) !== 'pre_boarding') conflict('INVALID_TRANSITION', 'Only pre-boarding employees can be activated.');
    const gaps = activationGaps(e);
    if (gaps.length) throw new MockError(422, 'ACTIVATION_BLOCKED', 'Activation is blocked until these items are complete.', Object.fromEntries(gaps.map((g, i) => [`gap_${i}`, g])));
    e.employee_code = nextCode(e.facility_id);
    e.lifecycle_state = 'probation';
    e.status = 'probation';
    const months = e.probation_months ?? 6;
    const pe = new Date(e.date_of_joining);
    pe.setMonth(pe.getMonth() + months);
    e.probation_end_date = pe.toISOString().slice(0, 10);
    e.clinical_access = e.staff_category === 'clinical' ? 'active' : 'not_applicable';
    if (!e.work_email) e.work_email = `${e.first_name.toLowerCase()}.${e.last_name.toLowerCase()}@cityhospital.example`;
    history().unshift({ id: newId('his'), employee_id: e.id, event_type: 'activated', from: 'Pre-boarding', to: 'Probation', effective_date: e.date_of_joining, actor_name: c.employee.full_name, timestamp: nowIso(), status: 'applied' });
    provisionLogin(e);
    audit(c, 'employee.activate', 'employee', e.id);
    return detail(c, e);
  });

  mock.get('/employees/:id/activation-check', (req) => {
    ctx(req);
    const e = empById(req.params.id) ?? notFound('Employee');
    return { ready: activationGaps(e).length === 0, missing: activationGaps(e) };
  });

  // Demo helper: mark mandatory docs/credentials/background as complete for a pre-boarding record.
  mock.post('/employees/:id/onboarding-checks', (req) => {
    const c = ctx(req);
    if (!HR_ROLES.includes(c.role)) forbidden();
    const e: any = empById(req.params.id) ?? notFound('Employee');
    const x = getExtra(e.id);
    const b = req.body ?? {};
    if (b.documents) x.compliance.document_checklist = 'complete';
    if (b.background) x.compliance.background_check = 'cleared';
    if (b.credentials) {
      x.clinical_verified = true;
      if (e.clinical_access === 'pending_verification') e.clinical_access = 'verified_pending_activation';
    }
    audit(c, 'employee.onboarding_check', 'employee', e.id, null, b);
    return { ready: activationGaps(e).length === 0, missing: activationGaps(e) };
  });

  mock.post('/employees/:id/lifecycle', (req) => {
    const c = ctx(req);
    const e: any = empById(req.params.id) ?? notFound('Employee');
    const b = req.body ?? {};
    const action = b.action as LifecycleAction;
    const t = TRANSITIONS[action];
    if (!t) badRequest('Unknown lifecycle action');
    if (!allowedActions(c, e).includes(action)) {
      if (!t.from.includes(lifecycleOf(e))) conflict('INVALID_TRANSITION', `Cannot ${action.replace('_', ' ')} an employee who is ${lifecycleOf(e).replace('_', ' ')}.`);
      forbidden();
    }
    if (!b.effective_date) badRequest('Effective date is required', { effective_date: 'Required' });
    if (!b.reason || String(b.reason).trim().length < 3) badRequest('Reason is required', { reason: 'Required' });
    const initiateOnly = c.role === 'hr_executive' || c.role === 'department_head';
    const future = new Date(b.effective_date).getTime() > Date.now() + 86400_000 / 2;
    const fromState = lifecycleOf(e);
    let from: string | null = null;
    let to: string | null = null;
    if (action === 'transfer') {
      if (!b.department_id) badRequest('New department is required', { department_id: 'Required' });
      if (b.facility_id && dep(b.department_id)?.facility_id !== b.facility_id) badRequest('Department does not belong to facility', { department_id: 'Does not belong to facility' });
      from = `${dep(e.department_id)?.name}`;
      to = `${dep(b.department_id)?.name}`;
    } else if (action === 'promote') {
      if (!b.designation_id && !b.grade_id) badRequest('Choose a new designation or grade');
      from = `${des(e.designation_id)?.name} (${grd(e.grade_id)?.code})`;
      to = `${des(b.designation_id ?? e.designation_id)?.name} (${grd(b.grade_id ?? e.grade_id)?.code})`;
    } else if (action === 'extend_probation') {
      if (!b.new_probation_end) badRequest('New probation end date is required', { new_probation_end: 'Required' });
      from = e.probation_end_date;
      to = b.new_probation_end;
    } else {
      from = fromState;
      to = t.to === 'same' ? fromState : t.to;
    }

    const status = initiateOnly ? 'pending_approval' : future ? 'scheduled' : 'applied';
    const h = { id: newId('his'), employee_id: e.id, event_type: action, from, to, effective_date: b.effective_date, reason: b.reason, actor_name: c.employee.full_name, timestamp: nowIso(), status, payload: b };
    history().unshift(h);

    const apply = () => {
      if (action === 'transfer') {
        if (b.facility_id) e.facility_id = b.facility_id;
        e.department_id = b.department_id;
        if (b.designation_id) e.designation_id = b.designation_id;
        if (b.reporting_manager_id) e.reporting_manager_id = b.reporting_manager_id;
      } else if (action === 'promote') {
        if (b.designation_id) e.designation_id = b.designation_id;
        if (b.grade_id) {
          e.grade_id = b.grade_id;
          e.grade_code = grd(b.grade_id)?.code;
        }
      } else if (action === 'extend_probation') {
        e.probation_end_date = b.new_probation_end;
      } else if (t.to !== 'same') {
        e.lifecycle_state = t.to;
        e.status = LIFECYCLE_TO_STATUS[t.to];
        if (action === 'confirm') {
          e.confirmation_date = b.effective_date;
          e.probation_end_date = null;
        }
      }
      e.updated_at = nowIso();
      getExtra(e.id).version += 1;
    };

    if (status === 'applied') apply();
    if (status === 'pending_approval') {
      createApproval({
        entity_type: 'lifecycle_change',
        entity_id: h.id,
        module: 'core_hr',
        title: `${action.replace('_', ' ')} — ${e.full_name}`,
        summary: `${from ?? ''} → ${to ?? ''} · effective ${b.effective_date}. ${b.reason}`,
        link: `/employees/${e.id}`,
        requester_id: c.employee.id,
        approver_role: 'hr_manager',
      });
    }
    audit(c, `employee.lifecycle.${action}`, 'employee', e.id, { state: fromState }, { state: lifecycleOf(e), status });
    if (status !== 'pending_approval') notify(e.id, `Employment update: ${action.replace('_', ' ')}`, `${from ?? ''} → ${to ?? ''}, effective ${b.effective_date}`, '/me/profile');
    return { status, history_id: h.id, employee: detail(c, e) };
  });

  onApprovalDecision('lifecycle_change', (a, decision) => {
    const h = history().find((x) => x.id === a.entity_id);
    if (!h) return;
    if (decision === 'rejected') {
      h.status = 'rejected';
      return;
    }
    const e: any = empById(h.employee_id);
    const b = h.payload ?? {};
    const future = new Date(h.effective_date).getTime() > Date.now() + 86400_000 / 2;
    h.status = future ? 'scheduled' : 'applied';
    if (!future && e) {
      const t = TRANSITIONS[h.event_type as LifecycleAction];
      if (h.event_type === 'transfer') {
        e.department_id = b.department_id ?? e.department_id;
        if (b.facility_id) e.facility_id = b.facility_id;
        if (b.reporting_manager_id) e.reporting_manager_id = b.reporting_manager_id;
      } else if (h.event_type === 'promote') {
        if (b.designation_id) e.designation_id = b.designation_id;
        if (b.grade_id) e.grade_id = b.grade_id;
      } else if (h.event_type === 'extend_probation') {
        e.probation_end_date = b.new_probation_end;
      } else if (t && t.to !== 'same') {
        e.lifecycle_state = t.to;
        e.status = LIFECYCLE_TO_STATUS[t.to];
        if (h.event_type === 'confirm') e.confirmation_date = h.effective_date;
      }
    }
  });

  mock.get('/employees/:id/history', (req) => {
    const c = ctx(req);
    const e = empById(req.params.id) ?? notFound('Employee');
    if (e.id !== c.employee.id && !(c.can('employee.view') && (inScope(c, e) || c.scope === 'all'))) forbidden();
    return history()
      .filter((h) => h.employee_id === e.id)
      .sort((a, b) => b.timestamp.localeCompare(a.timestamp))
      .map(({ payload, ...h }) => h);
  });

  /* ---------- Change requests (self-service edits) ---------- */
  mock.post('/employees/:id/change-requests', (req) => {
    const c = ctx(req);
    const e: any = empById(req.params.id) ?? notFound('Employee');
    if (e.id !== c.employee.id) forbidden('You can only request changes to your own profile.');
    const changes = Object.entries(req.body?.changes ?? {})
      .filter(([k, v]) => SELF_EDITABLE[k] && v !== undefined && String(v) !== String(readField(e, k) ?? ''))
      .map(([k, v]) => ({ field: k, label: SELF_EDITABLE[k], old_value: readField(e, k), new_value: String(v) }));
    if (!changes.length) badRequest('No changes detected.');
    if (changeRequests().some((r) => r.employee_id === e.id && r.status === 'pending')) conflict('PENDING_REQUEST_EXISTS', 'You already have a pending change request. Wait for HR to decide it first.');
    const r = { id: newId('chr'), employee_id: e.id, changes, reason: req.body?.reason, status: 'pending', created_at: nowIso() };
    changeRequests().unshift(r);
    createApproval({ entity_type: 'change_request', entity_id: r.id, module: 'core_hr', title: `Profile change — ${e.full_name}`, summary: changes.map((x) => x.label).join(', '), link: '/change-requests', requester_id: e.id, approver_role: 'hr_manager' });
    audit(c, 'change_request.create', 'employee', e.id, null, changes);
    return crView(r);
  });

  mock.get('/employees/:id/change-requests', (req) => {
    const c = ctx(req);
    if (req.params.id !== c.employee.id && !c.can('employee.edit')) forbidden();
    return changeRequests().filter((r) => r.employee_id === req.params.id).map(crView);
  });

  mock.get('/change-requests', (req) => {
    const c = ctx(req);
    c.require('employee.edit');
    let rows = changeRequests();
    if (req.query.status && req.query.status !== 'all') rows = rows.filter((r) => r.status === req.query.status);
    return paginate(rows.map(crView), req.query);
  });

  const decideChange = (c: Ctx, id: string, approve: boolean, reason?: string) => {
    const r = changeRequests().find((x) => x.id === id) ?? notFound('Change request');
    if (r.status !== 'pending') conflict('ALREADY_DECIDED', 'This change request has already been decided.');
    if (r.employee_id === c.employee.id) throw new MockError(403, 'SELF_APPROVAL_FORBIDDEN', 'You cannot approve your own change request.');
    if (!approve && !reason) badRequest('A reason is required to reject.');
    const e: any = empById(r.employee_id);
    if (approve) r.changes.forEach((ch: any) => writeField(e, ch.field, ch.new_value));
    r.status = approve ? 'approved' : 'rejected';
    r.decision_reason = reason;
    r.decided_by_name = c.employee.full_name;
    r.decided_at = nowIso();
    col.approvals()
      .filter((a) => a.entity_type === 'change_request' && a.entity_id === r.id && a.status === 'pending')
      .forEach((a) => {
        a.status = approve ? 'approved' : 'rejected';
        a.decided_by = c.employee.id;
        a.decided_at = nowIso();
        a.decision_comment = reason;
      });
    notify(r.employee_id, `Profile change ${r.status}`, reason, '/me/profile');
    audit(c, `change_request.${r.status}`, 'employee', r.employee_id, null, r.changes);
    return crView(r);
  };

  mock.post('/change-requests/:id/approve', (req) => {
    const c = ctx(req);
    c.require('employee.edit');
    const approve = req.body?.decision !== 'rejected';
    return decideChange(c, req.params.id!, approve, req.body?.reason);
  });

  // Decisions taken from the shared /approvals inbox apply the same way.
  onApprovalDecision('change_request', (a, decision, comment, c) => {
    const r = changeRequests().find((x) => x.id === a.entity_id);
    if (!r || r.status !== 'pending') return;
    const e: any = empById(r.employee_id);
    if (decision === 'approved') r.changes.forEach((ch: any) => writeField(e, ch.field, ch.new_value));
    r.status = decision;
    r.decision_reason = comment;
    r.decided_by_name = c.employee.full_name;
    r.decided_at = nowIso();
  });

  /* ---------- Bulk import ---------- */
  mock.post('/employees/import', (req) => {
    const c = ctx(req);
    c.require('employee.import');
    const rows: any[] = req.body?.rows ?? [];
    const mode = req.body?.mode === 'commit' ? 'commit' : 'dry_run';
    const results = rows.map((r, i) => {
      const msgs: string[] = [];
      let status: 'valid' | 'error' | 'warning' = 'valid';
      ['first_name', 'last_name', 'dob', 'gender', 'department_code', 'designation', 'grade', 'employment_type', 'date_of_joining', 'phone'].forEach((k) => {
        if (!r[k]) {
          msgs.push(`Missing ${k.replace('_', ' ')}`);
          status = 'error';
        }
      });
      const d = col.departments().find((x) => x.code === r.department_code);
      if (r.department_code && !d) {
        msgs.push(`Unknown department code "${r.department_code}"`);
        status = 'error';
      }
      if (r.designation && !col.designations().find((x) => x.name.toLowerCase() === String(r.designation).toLowerCase())) {
        msgs.push(`Unknown designation "${r.designation}"`);
        status = 'error';
      }
      if (r.grade && !col.grades().find((x) => x.code === r.grade)) {
        msgs.push(`Unknown grade "${r.grade}"`);
        status = 'error';
      }
      if (r.national_id && extra().some((x) => x.national_id === r.national_id)) {
        msgs.push('Duplicate national ID — matches an existing employee');
        status = 'error';
      }
      if (status !== 'error' && col.employees().some((e) => e.full_name.toLowerCase() === `${r.first_name} ${r.last_name}`.toLowerCase())) {
        msgs.push('Possible duplicate by name — review before commit');
        status = 'warning';
      }
      return { row: i + 2, name: `${r.first_name ?? ''} ${r.last_name ?? ''}`.trim() || '(blank)', status, messages: msgs, raw: r, department: d };
    });
    let committed = 0;
    if (mode === 'commit') {
      results
        .filter((r) => r.status !== 'error')
        .forEach((r) => {
          const desig = col.designations().find((x) => x.name.toLowerCase() === String(r.raw.designation).toLowerCase())!;
          const g = col.grades().find((x) => x.code === r.raw.grade)!;
          const id = newId('emp');
          col.employees().unshift({
            ...(col.employees()[0] as any),
            id,
            employee_code: null,
            first_name: r.raw.first_name,
            last_name: r.raw.last_name,
            full_name: `${r.raw.first_name} ${r.raw.last_name}`,
            gender: r.raw.gender,
            dob: r.raw.dob,
            phone: r.raw.phone,
            work_email: r.raw.email ?? '',
            facility_id: r.department!.facility_id,
            department_id: r.department!.id,
            designation_id: desig.id,
            grade_id: g.id,
            grade_code: g.code,
            cadre: desig.cadre,
            staff_category: desig.clinical ? 'clinical' : 'non_clinical',
            employment_type: r.raw.employment_type,
            date_of_joining: r.raw.date_of_joining,
            reporting_manager_id: null,
            status: 'pre_joining',
            lifecycle_state: 'pre_boarding',
            clinical_access: desig.clinical ? 'pending_verification' : 'not_applicable',
            created_at: nowIso(),
            updated_at: nowIso(),
          } as any);
          extra().push({ id, version: 1, national_id: r.raw.national_id, clinical: null, payroll_refs: { grade_band: g.code }, compliance: { background_check: 'pending', document_checklist: 'incomplete' } });
          committed++;
        });
      audit(c, 'employee.import', 'employee', 'bulk', null, { committed });
    }
    return {
      mode,
      total: results.length,
      valid: results.filter((r) => r.status === 'valid').length,
      warnings: results.filter((r) => r.status === 'warning').length,
      errors: results.filter((r) => r.status === 'error').length,
      rows: results.map(({ raw, department, ...r }) => r),
      committed: mode === 'commit' ? committed : undefined,
    };
  });
}
