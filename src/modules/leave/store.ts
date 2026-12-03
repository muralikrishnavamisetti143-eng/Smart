/**
 * Leave mock data layer (mock backend only — imported by leave/mock.ts and roster/store.ts).
 * Collections are prefixed `leave_`. Balances are ALWAYS derived from the append-only ledger.
 *
 * NOTE: roster/store.ts imports this file and vice-versa. Roster functions are only ever called
 * inside functions here (never at module load) so the import cycle is safe.
 */
import { db, newId } from '@/lib/mock/db';
import { col, createApproval, approverFor, empById, type Emp } from '@/lib/mock/shared';
import { dayjs } from '@/lib/utils';
import { rosteredWorkingDay } from '@/modules/roster/store';
import type {
  CompOff,
  Encashment,
  Holiday,
  LeaveBalance,
  LeavePolicy,
  LeaveRequest,
  LeaveType,
  LedgerEntry,
  WeeklyOffPattern,
} from './types';

/* ------------------------------------------------------------------ */
/* Local date helpers (kept local to avoid load-time cycles)           */
/* ------------------------------------------------------------------ */
export const lToday = () => dayjs().format('YYYY-MM-DD');
export const lAdd = (d: string, n: number) => dayjs(d).add(n, 'day').format('YYYY-MM-DD');
export const lWeekStart = (d: string) => lAdd(d, -((dayjs(d).day() + 6) % 7));
export function lDates(from: string, to: string) {
  const out: string[] = [];
  for (let d = from; d <= to; d = lAdd(d, 1)) out.push(d);
  return out;
}
/** Simulated payroll lock: everything up to the end of the previous month is locked. */
export const payrollLockDate = () => dayjs().startOf('month').subtract(1, 'day').format('YYYY-MM-DD');

const T0 = '2026-01-01T00:00:00Z';

/* ------------------------------------------------------------------ */
/* Seeds                                                               */
/* ------------------------------------------------------------------ */
function lt(code: string, name: string, color: string, p: Partial<LeaveType> = {}): LeaveType {
  return { id: `lt_${code.toLowerCase()}`, code, name, paid: true, encashable: false, half_day_allowed: false, confidential: false, facility_scope: null, color, status: 'active', created_at: T0, updated_at: T0, ...p };
}

function seedTypes(): LeaveType[] {
  return [
    lt('CL', 'Casual Leave', 'blue', { half_day_allowed: true }),
    lt('SL', 'Sick Leave', 'red', { half_day_allowed: true, confidential: true }),
    lt('EL', 'Earned Leave', 'green', { encashable: true, half_day_allowed: true }),
    lt('ML', 'Maternity Leave', 'purple', { confidential: true }),
    lt('PTL', 'Paternity Leave', 'teal'),
    lt('BRV', 'Bereavement Leave', 'gray'),
    lt('CO', 'Compensatory Off', 'amber', { half_day_allowed: true }),
    lt('LWP', 'Leave Without Pay', 'gray', { paid: false, half_day_allowed: true }),
    lt('QRN', 'Quarantine / Medical Isolation', 'red', { confidential: true }),
    lt('ACD', 'Academic / Conference Leave', 'purple'),
  ];
}

const elig = (p: Partial<LeavePolicy['eligibility']> = {}): LeavePolicy['eligibility'] => ({ grades: [], employment_types: [], genders: [], min_tenure_days: 0, exclude_probation: false, ...p });

function pol(type_code: string, p: Partial<LeavePolicy>): LeavePolicy {
  return {
    id: `lp_${type_code.toLowerCase()}`,
    type_code,
    entitlement: 0,
    accrual: { method: 'annual', rate: 0, pro_rata: true, start_from: 'doj' },
    carry_forward_cap: 0,
    encashable: false,
    encash_max_days: 0,
    eligibility: elig(),
    min_notice_days: 0,
    max_days_per_request: null,
    allow_negative: false,
    negative_limit: 0,
    docs_required: false,
    docs_required_after_days: 0,
    half_day_allowed: false,
    count_calendar_days: false,
    effective_from: '2026-01-01',
    version: 1,
    updated_at: T0,
    ...p,
  };
}

function seedPolicies(): LeavePolicy[] {
  const all = ['permanent', 'contract', 'visiting_consultant', 'locum', 'intern', 'outsourced'];
  return [
    pol('CL', { entitlement: 12, accrual: { method: 'annual', rate: 12, pro_rata: true, start_from: 'doj' }, min_notice_days: 1, max_days_per_request: 3, half_day_allowed: true, eligibility: elig({ employment_types: all.filter((t) => t !== 'visiting_consultant') }) }),
    pol('SL', { entitlement: 12, accrual: { method: 'annual', rate: 12, pro_rata: true, start_from: 'doj' }, allow_negative: true, negative_limit: 2, docs_required: true, docs_required_after_days: 2, half_day_allowed: true }),
    pol('EL', { entitlement: 15, accrual: { method: 'monthly', rate: 1.25, pro_rata: true, start_from: 'confirmation' }, carry_forward_cap: 30, encashable: true, encash_max_days: 15, min_notice_days: 7, half_day_allowed: true, eligibility: elig({ employment_types: ['permanent', 'contract'], exclude_probation: true }) }),
    pol('ML', { entitlement: 182, accrual: { method: 'upfront', rate: 182, pro_rata: false, start_from: 'doj' }, docs_required: true, docs_required_after_days: 0, min_notice_days: 14, count_calendar_days: true, eligibility: elig({ genders: ['female'], min_tenure_days: 80 }) }),
    pol('PTL', { entitlement: 10, accrual: { method: 'upfront', rate: 10, pro_rata: false, start_from: 'doj' }, max_days_per_request: 10, eligibility: elig({ genders: ['male'], min_tenure_days: 180 }) }),
    pol('BRV', { entitlement: 5, accrual: { method: 'upfront', rate: 5, pro_rata: false, start_from: 'doj' }, max_days_per_request: 5 }),
    pol('CO', { entitlement: 0, accrual: { method: 'none', rate: 0, pro_rata: false, start_from: 'doj' }, half_day_allowed: true }),
    pol('LWP', { entitlement: 0, accrual: { method: 'none', rate: 0, pro_rata: false, start_from: 'doj' }, half_day_allowed: true, min_notice_days: 3 }),
    pol('QRN', { entitlement: 14, accrual: { method: 'upfront', rate: 14, pro_rata: false, start_from: 'doj' }, docs_required: true, docs_required_after_days: 0, count_calendar_days: true }),
    pol('ACD', { entitlement: 10, accrual: { method: 'annual', rate: 10, pro_rata: true, start_from: 'doj' }, min_notice_days: 14, docs_required: true, docs_required_after_days: 0, eligibility: elig({ grades: ['M1', 'M2'] }) }),
  ];
}

const H = (y: number, rows: [string, string, 'public' | 'optional'][]) => rows.map(([md, name, type]) => ({ date: `${y}-${md}`, name, type }));
const HOLIDAYS_2026 = H(2026, [
  ['01-01', 'New Year', 'optional'],
  ['01-14', 'Makara Sankranti', 'optional'],
  ['01-26', 'Republic Day', 'public'],
  ['03-04', 'Holi', 'public'],
  ['03-19', 'Ugadi', 'public'],
  ['03-20', 'Eid-ul-Fitr', 'optional'],
  ['04-03', 'Good Friday', 'public'],
  ['04-14', 'Dr. Ambedkar Jayanti', 'public'],
  ['05-01', 'May Day', 'public'],
  ['05-27', 'Bakrid / Eid-al-Adha', 'optional'],
  ['08-15', 'Independence Day', 'public'],
  ['08-26', 'Onam', 'optional'],
  ['08-28', 'Raksha Bandhan', 'optional'],
  ['09-14', 'Ganesh Chaturthi', 'public'],
  ['10-02', 'Gandhi Jayanti', 'public'],
  ['10-20', 'Dussehra (Vijayadashami)', 'public'],
  ['11-01', 'Kannada Rajyotsava', 'public'],
  ['11-09', 'Deepavali (Balipadyami)', 'public'],
  ['12-25', 'Christmas', 'public'],
]);
const HOLIDAYS_2027 = H(2027, [
  ['01-01', 'New Year', 'optional'],
  ['01-15', 'Makara Sankranti', 'optional'],
  ['01-26', 'Republic Day', 'public'],
  ['03-10', 'Eid-ul-Fitr', 'optional'],
  ['03-22', 'Holi', 'public'],
  ['03-26', 'Good Friday', 'public'],
  ['04-07', 'Ugadi', 'public'],
  ['04-14', 'Dr. Ambedkar Jayanti', 'public'],
  ['05-01', 'May Day', 'public'],
  ['08-15', 'Independence Day', 'public'],
  ['08-17', 'Raksha Bandhan', 'optional'],
  ['09-04', 'Ganesh Chaturthi', 'public'],
  ['09-12', 'Onam', 'optional'],
  ['10-02', 'Gandhi Jayanti', 'public'],
  ['10-09', 'Dussehra (Vijayadashami)', 'public'],
  ['10-29', 'Deepavali', 'public'],
  ['11-01', 'Kannada Rajyotsava', 'public'],
  ['12-25', 'Christmas', 'public'],
]);

function seedHolidays(): Holiday[] {
  const out: Holiday[] = [];
  ['fac_main', 'fac_north', 'fac_clinic'].forEach((f) =>
    [...HOLIDAYS_2026, ...HOLIDAYS_2027].forEach((h) => {
      if (f === 'fac_clinic' && h.type === 'optional' && h.name.includes('Onam')) return;
      out.push({ id: `hol_${f}_${h.date}`, facility_id: f, year: Number(h.date.slice(0, 4)), date: h.date, name: h.name, type: h.type });
    }),
  );
  return out;
}

function seedWeeklyOffs(): WeeklyOffPattern[] {
  return [
    { id: 'wo_main_admin', name: 'Admin staff — Sat & Sun', facility_id: 'fac_main', applies_to: 'non_clinical', days: [0, 6], shift_aware: false, status: 'active' },
    { id: 'wo_main_clin', name: 'Clinical — Sunday (roster overrides)', facility_id: 'fac_main', applies_to: 'clinical', days: [0], shift_aware: true, status: 'active' },
    { id: 'wo_main_sup', name: 'Support staff — Sunday', facility_id: 'fac_main', applies_to: 'support', days: [0], shift_aware: true, status: 'active' },
    { id: 'wo_north_all', name: 'All staff — Sunday (roster overrides)', facility_id: 'fac_north', applies_to: 'all', days: [0], shift_aware: true, status: 'active' },
    { id: 'wo_clinic_all', name: 'OPD — Sunday', facility_id: 'fac_clinic', applies_to: 'all', days: [0], shift_aware: false, status: 'active' },
  ];
}

/* ---- eligibility ---- */
export function eligibility(emp: Emp, p: LeavePolicy | undefined): { eligible: boolean; reason?: string } {
  if (!p) return { eligible: false, reason: 'No active policy' };
  const e = p.eligibility;
  if (e.grades.length && !e.grades.includes(emp.grade_code)) return { eligible: false, reason: `Only for grades ${e.grades.join(', ')}` };
  if (e.employment_types.length && !e.employment_types.includes(emp.employment_type)) return { eligible: false, reason: `Not available for ${emp.employment_type.replace(/_/g, ' ')} staff` };
  if (e.genders.length && !e.genders.includes(emp.gender)) return { eligible: false, reason: 'Not applicable' };
  if (e.exclude_probation && (emp.status === 'probation' || emp.employment_type === 'intern')) return { eligible: false, reason: 'Not available during probation / internship' };
  const tenure = dayjs().diff(dayjs(emp.date_of_joining), 'day');
  if (tenure < e.min_tenure_days) return { eligible: false, reason: `Requires ${e.min_tenure_days} days of service (you have ${tenure})` };
  return { eligible: true };
}

/* ---- ledger seed ---- */
function seedLedger(): LedgerEntry[] {
  const out: LedgerEntry[] = [];
  const policies = seedPolicies();
  const p = (c: string) => policies.find((x) => x.type_code === c)!;
  const add = (employee_id: string, type_code: string, delta: number, reason: LedgerEntry['reason'], timestamp: string, note?: string, ref?: string) =>
    out.push({ id: `led_${out.length + 1}`, employee_id, type_code, delta, reason, note, ref: ref ?? null, timestamp, actor: 'System' });
  col.employees().forEach((e, idx) => {
    if (['exited', 'pre_joining'].includes(e.status)) return;
    const n = idx + 1;
    const doj = dayjs(e.date_of_joining);
    const joinedThisYear = doj.year() === 2026;
    const startMonth = joinedThisYear ? doj.month() : 0; // 0-based
    const proRata = (annual: number) => Math.round(((annual * (12 - startMonth)) / 12) * 2) / 2;
    const jan = joinedThisYear ? `${e.date_of_joining}T00:30:00Z` : '2026-01-01T00:30:00Z';
    for (const code of ['CL', 'SL', 'ACD']) {
      const pc = p(code);
      if (!eligibility(e, pc).eligible) continue;
      add(e.id, code, proRata(pc.entitlement), 'accrual', jan, `Annual credit 2026${joinedThisYear ? ' (pro-rata)' : ''}`);
    }
    for (const code of ['ML', 'PTL', 'BRV', 'QRN']) {
      const pc = p(code);
      if (!eligibility(e, pc).eligible) continue;
      add(e.id, code, pc.entitlement, 'accrual', jan, 'Entitlement 2026');
    }
    if (eligibility(e, p('EL')).eligible) {
      if (!joinedThisYear) add(e.id, 'EL', Math.min(30, (n % 5) * 6 + 4), 'carryforward', '2026-01-01T00:10:00Z', 'Carried forward from 2025 (cap 30)');
      if (!joinedThisYear && n % 5 === 4) add(e.id, 'EL', -2, 'lapse', '2026-01-01T00:11:00Z', 'Excess over carry-forward cap lapsed');
      for (let m = startMonth; m < 11; m++) add(e.id, 'EL', 1.25, 'accrual', `2026-${String(m + 1).padStart(2, '0')}-28T18:30:00Z`, `Monthly accrual ${dayjs(`2026-${m + 1}-01`).format('MMM YYYY')}`);
    }
    // historic availed leave
    const used: [string, number, string][] = [
      ['CL', n % 4, '2026-03-16'],
      ['SL', n % 3, '2026-06-08'],
      ['EL', (n % 5) + (n % 2 ? 1 : 0), '2026-09-21'],
    ];
    used.forEach(([code, d, dt]) => {
      if (!d) return;
      if (!eligibility(e, p(code)).eligible) return;
      if (dt < e.date_of_joining) return;
      add(e.id, code, -d, 'leave', `${dt}T10:00:00Z`, `Availed ${d} day(s)`, `hist_${e.id}_${code}`);
    });
  });
  // seeded approved requests
  seedRequestRows().forEach((r) => {
    if (r.status === 'approved') add(r.employee_id, r.type_code, -r.days, 'leave', r.decided_at ?? r.created_at, `Leave ${r.start_date} → ${r.end_date}`, r.id);
    if (r.status === 'cancelled' && r.decided_at) {
      add(r.employee_id, r.type_code, -r.days, 'leave', r.decided_at, `Leave ${r.start_date} → ${r.end_date}`, r.id);
      add(r.employee_id, r.type_code, r.days, 'cancel', r.updated_at, 'Cancelled — balance restored', r.id);
    }
  });
  // comp-off credits
  seedCompOffs().forEach((c) => add(c.employee_id, 'CO', c.days, 'compoff', c.created_at, `Comp-off for ${c.earned_ref}`, c.id));
  out.push({ id: 'led_adj_1', employee_id: 'emp_011', type_code: 'CL', delta: 1, reason: 'adjust', note: 'Correction: CL wrongly deducted for 15 Mar (was on duty per attendance)', ref: null, timestamp: '2026-04-02T07:00:00Z', actor: 'Ananya Rao' });
  return out;
}

function seedRequestRows(): LeaveRequest[] {
  const mon = lWeekStart(lToday());
  const ago = (h: number) => dayjs().subtract(h, 'hour').toISOString();
  const base = (p: Partial<LeaveRequest> & Pick<LeaveRequest, 'id' | 'employee_id' | 'type_code' | 'start_date' | 'end_date' | 'days' | 'status' | 'reason'>): LeaveRequest => ({
    half_day: false,
    half_day_part: null,
    attachment_id: null,
    attachment_name: null,
    approval_id: null,
    approver_id: approverFor(p.employee_id),
    applied_by: p.employee_id,
    decision_comment: null,
    decided_by: null,
    decided_at: null,
    raise_open_shifts: false,
    roster_impact: { shifts_released: [] },
    excluded_dates: [],
    created_at: ago(30),
    updated_at: ago(30),
    ...p,
  });
  return [
    base({ id: 'lr_001', employee_id: 'emp_008', type_code: 'SL', start_date: lAdd(mon, 3), end_date: lAdd(mon, 4), days: 2, status: 'pending', reason: 'High fever since last night — physician advised 2 days rest.', created_at: ago(3), updated_at: ago(3) }),
    base({ id: 'lr_002', employee_id: 'emp_023', type_code: 'EL', start_date: lAdd(mon, 10), end_date: lAdd(mon, 11), days: 2, status: 'approved', reason: 'Sister’s wedding in Mysuru.', decided_by: 'emp_004', decided_at: ago(48), decision_comment: 'Approved — enjoy!', created_at: ago(100), updated_at: ago(48) }),
    base({ id: 'lr_003', employee_id: 'emp_005', type_code: 'EL', start_date: lAdd(mon, 14), end_date: lAdd(mon, 18), days: 5, status: 'pending', reason: 'Annual family vacation.', created_at: ago(20), updated_at: ago(20) }),
    base({ id: 'lr_004', employee_id: 'emp_013', type_code: 'CL', start_date: lAdd(mon, 9), end_date: lAdd(mon, 9), days: 1, status: 'pending', reason: 'Personal work at bank.', created_at: ago(8), updated_at: ago(8) }),
    base({ id: 'lr_005', employee_id: 'emp_010', type_code: 'CL', start_date: lAdd(mon, 8), end_date: lAdd(mon, 8), days: 0.5, half_day: true, half_day_part: 'second', status: 'pending', reason: 'Child’s school annual day.', created_at: ago(6), updated_at: ago(6) }),
    base({ id: 'lr_006', employee_id: 'emp_017', type_code: 'CL', start_date: '2026-11-12', end_date: '2026-11-13', days: 2, status: 'approved', reason: 'Festival travel.', decided_by: 'emp_005', decided_at: '2026-11-05T09:00:00Z', created_at: '2026-11-03T09:00:00Z', updated_at: '2026-11-05T09:00:00Z' }),
    base({ id: 'lr_007', employee_id: 'emp_025', type_code: 'CL', start_date: '2026-11-21', end_date: '2026-11-21', days: 1, status: 'rejected', reason: 'Exam preparation.', decided_by: 'emp_004', decided_at: '2026-11-18T11:00:00Z', decision_comment: 'ICU short-staffed that weekend; please reapply for a weekday.', created_at: '2026-11-17T09:00:00Z', updated_at: '2026-11-18T11:00:00Z' }),
    base({ id: 'lr_008', employee_id: 'emp_009', type_code: 'EL', start_date: '2026-10-26', end_date: '2026-10-28', days: 3, status: 'cancelled', reason: 'Travel plans.', decided_by: 'emp_003', decided_at: '2026-10-15T10:00:00Z', created_at: '2026-10-12T09:00:00Z', updated_at: '2026-10-20T09:00:00Z' }),
    base({ id: 'lr_009', employee_id: 'emp_003', type_code: 'ACD', start_date: lAdd(mon, 22), end_date: lAdd(mon, 24), days: 3, status: 'approved', reason: 'Speaker at National Emergency Medicine Conference, Chennai.', attachment_name: 'conference-invite.pdf', decided_by: 'emp_002', decided_at: ago(200), created_at: ago(300), updated_at: ago(200) }),
    base({ id: 'lr_010', employee_id: 'emp_008', type_code: 'CL', start_date: '2026-10-05', end_date: '2026-10-05', days: 1, status: 'approved', reason: 'Personal.', decided_by: 'emp_004', decided_at: '2026-09-28T09:00:00Z', created_at: '2026-09-25T09:00:00Z', updated_at: '2026-09-28T09:00:00Z' }),
  ];
}

function seedCompOffs(): CompOff[] {
  return [
    { id: 'co_1', employee_id: 'emp_008', earned_on: '2026-11-09', earned_ref: 'Deepavali holiday duty (ICU night)', days: 1, expiry: '2027-02-07', status: 'earned', granted_by: 'emp_004', created_at: '2026-11-10T06:00:00Z' },
    { id: 'co_2', employee_id: 'emp_011', earned_on: '2026-11-01', earned_ref: 'Kannada Rajyotsava duty', days: 1, expiry: '2027-01-30', status: 'earned', granted_by: 'emp_004', created_at: '2026-11-02T06:00:00Z' },
    { id: 'co_3', employee_id: 'emp_009', earned_on: '2026-08-15', earned_ref: 'Independence Day ER duty', days: 1, expiry: '2026-11-13', status: 'earned', granted_by: 'emp_003', created_at: '2026-08-16T06:00:00Z' },
  ];
}

function seedEncashments(): Encashment[] {
  return [
    { id: 'enc_1', employee_id: 'emp_022', type_code: 'EL', days: 8, rate_basis: 'basic_per_day', reason: 'exit', status: 'pending', requested_by: 'emp_001', created_at: dayjs().subtract(2, 'day').toISOString() },
    { id: 'enc_2', employee_id: 'emp_012', type_code: 'EL', days: 5, rate_basis: 'basic_per_day', reason: 'year_end', status: 'approved', requested_by: 'emp_012', decided_by: 'emp_001', created_at: '2026-01-10T05:00:00Z' },
  ];
}

/* ------------------------------------------------------------------ */
/* Collections                                                         */
/* ------------------------------------------------------------------ */
let approvalsEnsured = false;

export const lc = {
  types: () => db.collection<LeaveType>('leave_types', seedTypes),
  policies: () => db.collection<LeavePolicy>('leave_policies', seedPolicies),
  ledger: () => db.collection<LedgerEntry>('leave_ledger', seedLedger),
  requests: () => {
    const rows = db.collection<LeaveRequest>('leave_requests', seedRequestRows);
    if (!approvalsEnsured) {
      approvalsEnsured = true;
      ensureApprovals(rows);
    }
    return rows;
  },
  holidays: () => db.collection<Holiday>('leave_holidays', seedHolidays),
  weeklyOffs: () => db.collection<WeeklyOffPattern>('leave_weekly_offs', seedWeeklyOffs),
  compOffs: () => db.collection<CompOff>('leave_comp_offs', seedCompOffs),
  encashments: () => db.collection<Encashment>('leave_encashments', seedEncashments),
};

/** Pending seeded requests get a shared-engine approval lazily (idempotent). */
function ensureApprovals(rows: LeaveRequest[]) {
  const approvals = col.approvals();
  rows
    .filter((r) => r.status === 'pending')
    .forEach((r) => {
      const existing = approvals.find((a) => a.entity_type === 'leave_request' && a.entity_id === r.id);
      if (existing) {
        r.approval_id = existing.id;
        return;
      }
      const a = createLeaveApproval(r);
      r.approval_id = a.id;
    });
}

export function createLeaveApproval(r: LeaveRequest) {
  const e = empById(r.employee_id);
  const t = lc.types().find((x) => x.code === r.type_code);
  const approver = approverFor(r.employee_id);
  r.approver_id = approver;
  return createApproval({
    entity_type: 'leave_request',
    entity_id: r.id,
    module: 'leave',
    title: `${t?.name ?? r.type_code} — ${e?.full_name ?? r.employee_id}`,
    summary: `${r.days} day(s): ${dayjs(r.start_date).format('DD MMM')}${r.end_date !== r.start_date ? ` – ${dayjs(r.end_date).format('DD MMM YYYY')}` : ` ${dayjs(r.start_date).format('YYYY')}`}${r.half_day ? ' (half-day)' : ''}`,
    link: '/leave/approvals',
    requester_id: r.employee_id,
    approver_id: approver,
    approver_role: approver ? null : 'hr_manager',
    meta: { type_code: r.type_code, start_date: r.start_date, end_date: r.end_date, days: r.days },
  });
}

/* ------------------------------------------------------------------ */
/* Contract used by roster/store.ts                                    */
/* ------------------------------------------------------------------ */
export function approvedLeaveDates(employeeId: string, from: string, to: string): Map<string, { request_id: string; type_code: string; half_day: boolean }> {
  const out = new Map<string, { request_id: string; type_code: string; half_day: boolean }>();
  db.collection<LeaveRequest>('leave_requests', seedRequestRows)
    .filter((r) => r.employee_id === employeeId && r.status === 'approved' && r.start_date <= to && r.end_date >= from)
    .forEach((r) => {
      lDates(r.start_date > from ? r.start_date : from, r.end_date < to ? r.end_date : to).forEach((d) => out.set(d, { request_id: r.id, type_code: r.type_code, half_day: r.half_day }));
    });
  return out;
}

/** Public holiday at a facility (optional holidays are not facility-wide closures). */
export function holidayOn(facilityId: string, date: string): { name: string; type: 'public' | 'optional' } | undefined {
  const h = lc.holidays().find((x) => x.facility_id === facilityId && x.date === date && x.type === 'public');
  return h ? { name: h.name, type: h.type } : undefined;
}

/* ------------------------------------------------------------------ */
/* Domain helpers                                                      */
/* ------------------------------------------------------------------ */
export const typeByCode = (code: string) => lc.types().find((t) => t.code === code);
export const policyFor = (code: string) => lc.policies().find((p) => p.type_code === code);

export function weeklyOffPatternFor(emp: Emp) {
  const pats = lc.weeklyOffs().filter((p) => p.facility_id === emp.facility_id && p.status === 'active');
  return pats.find((p) => p.applies_to === emp.staff_category) ?? pats.find((p) => p.applies_to === 'all') ?? null;
}

/** Days charged for a span, excluding public holidays and weekly-offs (roster-aware). */
export function computeDays(emp: Emp, typeCode: string, from: string, to: string, halfDay: boolean) {
  const p = policyFor(typeCode);
  const dates = lDates(from, to);
  const excluded: { date: string; reason: string }[] = [];
  let counted = 0;
  const pattern = weeklyOffPatternFor(emp);
  dates.forEach((d) => {
    if (p?.count_calendar_days) {
      counted++;
      return;
    }
    const h = holidayOn(emp.facility_id, d);
    if (h) {
      excluded.push({ date: d, reason: `Holiday — ${h.name}` });
      return;
    }
    const rostered = rosteredWorkingDay(emp.id, d);
    if (rostered === false) {
      excluded.push({ date: d, reason: 'Weekly off (per published roster)' });
      return;
    }
    if (rostered === undefined && pattern?.days.includes(dayjs(d).day())) {
      excluded.push({ date: d, reason: `Weekly off (${pattern.name})` });
      return;
    }
    counted++;
  });
  const days = halfDay && counted > 0 ? 0.5 : counted;
  return { days, calendar_days: dates.length, excluded };
}

const r2 = (n: number) => Math.round(n * 100) / 100;

export function balanceFor(emp: Emp, typeCode: string): LeaveBalance {
  const t = typeByCode(typeCode)!;
  const p = policyFor(typeCode);
  const entries = lc.ledger().filter((l) => l.employee_id === emp.id && l.type_code === typeCode);
  const balance = r2(entries.reduce((a, l) => a + l.delta, 0));
  const accrued = r2(entries.filter((l) => ['accrual', 'compoff', 'carryforward'].includes(l.reason) || (l.reason === 'adjust' && l.delta > 0)).reduce((a, l) => a + l.delta, 0));
  const used = r2(-entries.filter((l) => l.reason === 'leave' || l.reason === 'cancel').reduce((a, l) => a + l.delta, 0));
  const carried = r2(entries.filter((l) => l.reason === 'carryforward').reduce((a, l) => a + l.delta, 0));
  const pending = r2(lc.requests().filter((r) => r.employee_id === emp.id && r.type_code === typeCode && r.status === 'pending').reduce((a, r) => a + r.days, 0));
  const el = eligibility(emp, p);
  return {
    type_code: t.code,
    type_name: t.name,
    color: t.color,
    paid: t.paid,
    half_day_allowed: t.half_day_allowed && (p?.half_day_allowed ?? false),
    balance,
    accrued,
    used,
    pending,
    available: r2(balance - pending),
    carried_forward: carried,
    entitlement: p?.entitlement ?? 0,
    eligible: el.eligible,
    ineligible_reason: el.reason ?? null,
    allow_negative: p?.allow_negative ?? false,
    negative_limit: p?.negative_limit ?? 0,
    as_of: lToday(),
  };
}

export function balancesFor(emp: Emp) {
  return lc.types().filter((t) => t.status === 'active').map((t) => balanceFor(emp, t.code));
}

export function addLedger(entry: Omit<LedgerEntry, 'id' | 'timestamp'> & { timestamp?: string }) {
  const row: LedgerEntry = { id: newId('led'), timestamp: new Date().toISOString(), ...entry };
  db.insert('leave_ledger', row);
  return row;
}

/** Expire comp-offs past expiry (writes a lapse ledger entry once). */
export function expireCompOffs() {
  const today = lToday();
  lc.compOffs()
    .filter((c) => c.status === 'earned' && c.expiry < today)
    .forEach((c) => {
      c.status = 'expired';
      addLedger({ employee_id: c.employee_id, type_code: 'CO', delta: -c.days, reason: 'lapse', note: `Comp-off expired (${c.earned_ref})`, ref: c.id, actor: 'System' });
    });
}

/** Mock per-day basic used for liability/encashment estimates (decimal string). */
export function perDayBasic(emp: Emp): string {
  const monthly: Record<string, number> = { M1: 220000, M2: 120000, N1: 75000, N2: 42000, T1: 38000, A1: 90000, A2: 40000, S1: 18000 };
  return ((monthly[emp.grade_code] ?? 30000) / 30).toFixed(2);
}
