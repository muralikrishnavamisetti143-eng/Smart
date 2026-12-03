/** Mock API handlers for module: leave. Registered once by src/lib/mock/handlers/index.ts. */
import { badRequest, conflict, forbidden, mock, MockError, notFound, paginate, textMatch, type MockRequest } from '@/lib/mock/adapter';
import { db, newId, nowIso } from '@/lib/mock/db';
import {
  audit,
  canDecide,
  cancelApprovalsFor,
  col,
  ctx,
  decideApproval,
  empById,
  empRef,
  inScope,
  notify,
  onApprovalDecision,
  type Ctx,
  type Emp,
} from '@/lib/mock/shared';
import { dayjs } from '@/lib/utils';
import { releaseShiftsForLeave, restoreShiftsForLeave, rosterImpact } from '@/modules/roster/store';
import {
  addLedger,
  balanceFor,
  balancesFor,
  computeDays,
  createLeaveApproval,
  eligibility,
  expireCompOffs,
  lc,
  lDates,
  lToday,
  payrollLockDate,
  perDayBasic,
  policyFor,
  typeByCode,
} from './store';
import type { ApplyInput, Holiday, LeavePolicy, LeavePreview, LeaveRequest, LeaveRequestDetail, LeaveType, PreviewIssue, WeeklyOffPattern } from './types';

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */
const isHr = (c: Ctx) => c.can(['leave.manage', 'leave.adjust']);

function mustEmp(id?: string | null): Emp {
  const e = empById(id);
  if (!e) notFound('Employee');
  return e;
}

function canSeeEmployee(c: Ctx, e: Emp) {
  if (e.id === c.employee.id) return true;
  return c.can(['leave.view', 'leave.approve', 'leave.manage']) && inScope(c, e);
}

function shapeRequest(c: Ctx, r: LeaveRequest): LeaveRequest {
  const t = typeByCode(r.type_code);
  const masked = !!t?.confidential && r.employee_id !== c.employee.id && !isHr(c);
  return {
    ...r,
    employee: empRef(r.employee_id),
    approver: empRef(r.approver_id),
    type_name: t?.name ?? r.type_code,
    reason: masked ? 'Confidential — hidden as per leave policy' : r.reason,
    reason_masked: masked,
    attachment_name: masked && r.attachment_name ? 'Restricted document' : r.attachment_name,
  };
}

function impactView(employeeId: string, from: string, to: string) {
  const i = rosterImpact(employeeId, from, to);
  return i;
}

/** Validate an application. Returns days, excluded dates and the list of errors (empty = ok). */
function evaluate(_c: Ctx, emp: Emp, input: ApplyInput, ignoreRequestId?: string): Omit<LeavePreview, 'impact'> & { errors: PreviewIssue[] } {
  const errors: PreviewIssue[] = [];
  const warnings: PreviewIssue[] = [];
  const t = typeByCode(input.type_code);
  const p = policyFor(input.type_code);
  if (!t || t.status !== 'active' || !p) {
    return { days: 0, calendar_days: 0, excluded: [], balance_before: 0, balance_after: 0, docs_required: false, half_day_allowed: false, errors: [{ code: 'validation_error', message: 'Select a valid leave type.' }], warnings };
  }
  const halfAllowed = t.half_day_allowed && p.half_day_allowed;
  if (!input.start_date || !input.end_date) errors.push({ code: 'validation_error', message: 'Select the start and end dates.' });
  else if (input.end_date < input.start_date) errors.push({ code: 'validation_error', message: 'End date cannot be before the start date.' });
  if (input.half_day && !halfAllowed) errors.push({ code: 'HALF_DAY_NOT_ALLOWED', message: `${t.name} cannot be taken as a half-day.` });
  if (input.half_day && input.start_date !== input.end_date) errors.push({ code: 'validation_error', message: 'Half-day leave must start and end on the same date.' });
  const el = eligibility(emp, p);
  if (!el.eligible) errors.push({ code: 'NOT_ELIGIBLE', message: `Not eligible for ${t.name}: ${el.reason}` });

  const valid = input.start_date && input.end_date && input.end_date >= input.start_date;
  const calc = valid ? computeDays(emp, t.code, input.start_date, input.end_date, !!input.half_day) : { days: 0, calendar_days: 0, excluded: [] };
  const bal = balanceFor(emp, t.code);
  const pendingExcl = ignoreRequestId ? lc.requests().find((r) => r.id === ignoreRequestId && r.status === 'pending')?.days ?? 0 : 0;
  const available = bal.available + pendingExcl;
  const after = Math.round((available - calc.days) * 100) / 100;

  if (valid) {
    const today = lToday();
    const notice = dayjs(input.start_date).diff(dayjs(today), 'day');
    if (p.min_notice_days > 0 && notice < p.min_notice_days && input.start_date >= today)
      errors.push({ code: 'MIN_NOTICE', message: `${t.name} needs at least ${p.min_notice_days} day(s) notice — the earliest start date is ${dayjs(today).add(p.min_notice_days, 'day').format('DD MMM YYYY')}.` });
    if (input.start_date <= payrollLockDate())
      errors.push({ code: 'PERIOD_LOCKED', message: `Payroll for the period up to ${dayjs(payrollLockDate()).format('DD MMM YYYY')} is locked. Back-dated leave must be raised with HR as a next-cycle correction.` });
    else if (input.start_date < today) warnings.push({ code: 'BACK_DATED', message: 'This is back-dated leave; it will need approval and may be checked against attendance.' });
    const overlap = lc
      .requests()
      .find((r) => r.id !== ignoreRequestId && r.employee_id === emp.id && ['pending', 'approved'].includes(r.status) && r.start_date <= input.end_date && r.end_date >= input.start_date);
    if (overlap)
      errors.push({ code: 'OVERLAPPING_LEAVE', message: `Overlaps your ${overlap.status} ${typeByCode(overlap.type_code)?.name ?? ''} (${dayjs(overlap.start_date).format('DD MMM')} – ${dayjs(overlap.end_date).format('DD MMM')}).` });
    if (calc.days === 0) errors.push({ code: 'NO_WORKING_DAYS', message: 'The selected dates are all holidays or weekly-offs — nothing to charge.' });
    if (p.max_days_per_request && calc.days > p.max_days_per_request) errors.push({ code: 'MAX_DAYS_EXCEEDED', message: `${t.name} allows at most ${p.max_days_per_request} day(s) per request.` });
    if (t.code !== 'LWP') {
      const floor = p.allow_negative ? -p.negative_limit : 0;
      if (after < floor)
        errors.push({
          code: 'INSUFFICIENT_BALANCE',
          message: `Insufficient ${t.name} balance: ${available} available, ${calc.days} requested${p.allow_negative ? ` (may go negative up to ${p.negative_limit})` : ''}. Consider Leave Without Pay.`,
        });
      else if (after < 0) warnings.push({ code: 'NEGATIVE_BALANCE', message: `Your balance will go negative (${after}). It will be adjusted against future accruals.` });
      else if (after <= 1 && t.paid) warnings.push({ code: 'LOW_BALANCE', message: `Low balance: only ${after} day(s) left after this request.` });
    } else warnings.push({ code: 'LOP', message: 'Leave Without Pay is unpaid — these days will be treated as loss of pay.' });
  }
  const docs = p.docs_required && calc.days > p.docs_required_after_days;
  return {
    days: calc.days,
    calendar_days: calc.calendar_days,
    excluded: calc.excluded,
    balance_before: available,
    balance_after: after,
    docs_required: docs,
    half_day_allowed: halfAllowed,
    errors,
    warnings,
  };
}

function detail(c: Ctx, r: LeaveRequest): LeaveRequestDetail {
  const emp = mustEmp(r.employee_id);
  const approval = r.approval_id ? col.approvals().find((a) => a.id === r.approval_id) : undefined;
  const history: LeaveRequestDetail['history'] = [{ id: 'h1', title: `Applied by ${empById(r.applied_by)?.full_name ?? emp.full_name}`, meta: dayjs(r.created_at).format('DD MMM YYYY, hh:mm A') }];
  if (r.status === 'pending') history.push({ id: 'h2', title: `Awaiting ${empById(r.approver_id)?.full_name ?? 'HR'}`, meta: 'Pending decision', tone: 'amber' });
  if (r.decided_at && r.status !== 'pending')
    history.push({ id: 'h3', title: `${r.status === 'rejected' ? 'Rejected' : 'Approved'} by ${empById(r.decided_by)?.full_name ?? '—'}`, meta: `${dayjs(r.decided_at).format('DD MMM YYYY, hh:mm A')}${r.decision_comment ? ` · “${r.decision_comment}”` : ''}`, tone: r.status === 'rejected' ? 'red' : 'green' });
  if (r.status === 'cancelled') history.push({ id: 'h4', title: 'Cancelled', meta: dayjs(r.updated_at).format('DD MMM YYYY, hh:mm A'), tone: 'red' });
  return {
    ...shapeRequest(c, r),
    balance: balanceFor(emp, r.type_code),
    impact: impactView(r.employee_id, r.start_date, r.end_date),
    can_decide: !!approval && canDecide(c, approval) && c.can('leave.approve'),
    can_cancel: canCancel(c, r).ok,
    history,
  };
}

function canCancel(c: Ctx, r: LeaveRequest): { ok: boolean; reason?: string } {
  if (!['pending', 'approved'].includes(r.status)) return { ok: false, reason: 'Only pending or approved leave can be cancelled.' };
  const emp = empById(r.employee_id);
  const own = r.employee_id === c.employee.id;
  const manager = c.can(['leave.approve', 'leave.manage']) && inScope(c, emp);
  if (!own && !manager) return { ok: false, reason: 'You cannot cancel this request.' };
  if (r.status === 'approved' && r.start_date <= payrollLockDate()) return { ok: false, reason: 'PERIOD_LOCKED' };
  if (own && !manager && r.status === 'approved' && r.start_date <= lToday()) return { ok: false, reason: 'Approved leave can only be cancelled by you before it starts. Contact your manager.' };
  return { ok: true };
}

function apply(c: Ctx, body: ApplyInput & { attachment_name?: string | null }) {
  const forId = body.employee_id && body.employee_id !== c.employee.id ? body.employee_id : c.employee.id;
  const onBehalf = forId !== c.employee.id;
  if (onBehalf) {
    if (!c.can(['leave.manage', 'leave.approve'])) forbidden('You cannot apply on behalf of others.');
    if (!inScope(c, empById(forId))) forbidden('Employee is outside your scope.');
  } else c.require('self.leave.apply');
  const emp = mustEmp(forId);
  const ev = evaluate(c, emp, body);
  if (ev.docs_required && !body.attachment_name && !ev.errors.length)
    throw new MockError(422, 'DOCUMENT_REQUIRED', 'A supporting document (e.g. medical certificate) is required for this request.', { attachment: 'Required' });
  if (ev.errors.length) {
    const e = ev.errors[0]!;
    throw new MockError(e.code === 'validation_error' ? 422 : 409, e.code, e.message);
  }
  const r: LeaveRequest = {
    id: newId('lr'),
    employee_id: emp.id,
    type_code: body.type_code,
    start_date: body.start_date,
    end_date: body.end_date,
    days: ev.days,
    half_day: !!body.half_day,
    half_day_part: body.half_day ? body.half_day_part ?? 'first' : null,
    reason: String(body.reason ?? '').trim(),
    attachment_id: body.attachment_name ? newId('doc') : null,
    attachment_name: body.attachment_name ?? null,
    status: 'pending',
    approval_id: null,
    approver_id: null,
    applied_by: c.employee.id,
    raise_open_shifts: false,
    roster_impact: { shifts_released: [] },
    excluded_dates: ev.excluded,
    created_at: nowIso(),
    updated_at: nowIso(),
  };
  db.insert('leave_requests', r);
  r.approval_id = createLeaveApproval(r).id;
  audit(c, 'leave.applied', 'leave_request', r.id, null, { type: r.type_code, start: r.start_date, end: r.end_date, days: r.days, on_behalf: onBehalf });
  if (onBehalf) notify(emp.id, 'Leave applied on your behalf', `${typeByCode(r.type_code)?.name}: ${r.days} day(s)`, '/me/leave');
  return { request: shapeRequest(c, r), balance: balanceFor(emp, r.type_code), impact: impactView(emp.id, r.start_date, r.end_date) };
}

/* ------------------------------------------------------------------ */
/* Registration                                                        */
/* ------------------------------------------------------------------ */
export function registerMock() {
  /* ----- approval engine hook ----- */
  onApprovalDecision('leave_request', (a, decision, comment, c) => {
    const r = lc.requests().find((x) => x.id === a.entity_id);
    if (!r || r.status !== 'pending') return;
    r.decided_by = c.employee.id;
    r.decided_at = nowIso();
    r.decision_comment = comment ?? null;
    r.updated_at = nowIso();
    if (decision === 'rejected') {
      r.status = 'rejected';
      audit(c, 'leave.rejected', 'leave_request', r.id, { status: 'pending' }, { status: 'rejected', reason: comment });
      return;
    }
    r.status = 'approved';
    addLedger({ employee_id: r.employee_id, type_code: r.type_code, delta: -r.days, reason: 'leave', note: `Leave ${r.start_date} → ${r.end_date}`, ref: r.id, actor: c.employee.full_name });
    const released = releaseShiftsForLeave(r.employee_id, r.start_date, r.end_date, r.id, { raiseOpenShifts: !!r.raise_open_shifts, actorEmployeeId: c.employee.id });
    r.roster_impact = { shifts_released: released.map((x) => x.id) };
    if (released.length) {
      const emp = empById(r.employee_id);
      const head = col.departments().find((d: any) => d.id === emp?.department_id) as { head_id?: string | null } | undefined;
      const msg = `${released.length} rostered shift(s) of ${emp?.full_name} released${r.raise_open_shifts ? ' — open shifts raised for cover' : ' — arrange cover'}.`;
      if (head?.head_id && head.head_id !== c.employee.id) notify(head.head_id, 'Leave created a roster gap', msg, '/roster');
      if (!r.raise_open_shifts) notify(c.employee.id, 'Leave created a roster gap', msg, '/roster');
    }
    audit(c, 'leave.approved', 'leave_request', r.id, { status: 'pending' }, { status: 'approved', shifts_released: released.length });
  });

  /* ----- types ----- */
  mock.get('/leave/types', (req) => {
    ctx(req);
    return lc.types();
  });
  mock.post('/leave/types', (req) => {
    const c = ctx(req);
    c.require('leave.policy.manage');
    const b = req.body as Partial<LeaveType>;
    const code = String(b.code ?? '').trim().toUpperCase();
    if (!code || !b.name) badRequest('Code and name are required.', { code: !code ? 'Required' : '', name: !b.name ? 'Required' : '' });
    if (lc.types().some((t) => t.code === code)) conflict('DUPLICATE_CODE', `Leave type ${code} already exists.`);
    const t: LeaveType = { id: newId('lt'), code, name: b.name!, paid: !!b.paid, encashable: !!b.encashable, half_day_allowed: !!b.half_day_allowed, confidential: !!b.confidential, facility_scope: b.facility_scope?.length ? b.facility_scope : null, color: b.color ?? 'blue', status: b.status ?? 'active', created_at: nowIso(), updated_at: nowIso() };
    db.insert('leave_types', t);
    if (!policyFor(code))
      db.insert<LeavePolicy>('leave_policies', {
        id: newId('lp'), type_code: code, entitlement: 0, accrual: { method: 'none', rate: 0, pro_rata: false, start_from: 'doj' }, carry_forward_cap: 0, encashable: t.encashable, encash_max_days: 0,
        eligibility: { grades: [], employment_types: [], genders: [], min_tenure_days: 0, exclude_probation: false }, min_notice_days: 0, max_days_per_request: null, allow_negative: false, negative_limit: 0,
        docs_required: false, docs_required_after_days: 0, half_day_allowed: t.half_day_allowed, count_calendar_days: false, effective_from: lToday(), version: 1, updated_at: nowIso(),
      });
    audit(c, 'leave_type.created', 'leave_type', t.id, null, t);
    return t;
  });
  mock.patch('/leave/types/:id', (req) => {
    const c = ctx(req);
    c.require('leave.policy.manage');
    const t = lc.types().find((x) => x.id === req.params.id) ?? notFound('Leave type');
    const before = { ...t };
    const { code: _code, id: _id, ...rest } = req.body as Partial<LeaveType>;
    Object.assign(t, rest, { updated_at: nowIso() });
    audit(c, 'leave_type.updated', 'leave_type', t.id, before, t);
    return t;
  });

  /* ----- policies ----- */
  mock.get('/leave/policies', (req) => {
    ctx(req);
    return lc.policies();
  });
  const validatePolicy = (p: Partial<LeavePolicy>) => {
    const fe: Record<string, string> = {};
    if ((p.entitlement ?? 0) < 0) fe.entitlement = 'Cannot be negative';
    if (p.accrual?.method === 'monthly' && p.entitlement && Math.abs((p.accrual.rate ?? 0) * 12 - p.entitlement) > 0.01) fe['accrual.rate'] = `Monthly rate × 12 (${(p.accrual.rate ?? 0) * 12}) must equal the annual entitlement (${p.entitlement})`;
    if ((p.carry_forward_cap ?? 0) < 0) fe.carry_forward_cap = 'Cannot be negative';
    if (p.encashable && !(p.encash_max_days! > 0)) fe.encash_max_days = 'Set the maximum encashable days';
    if (p.allow_negative && !(p.negative_limit! > 0)) fe.negative_limit = 'Set the negative limit';
    if (Object.keys(fe).length) badRequest('Please fix the highlighted policy fields.', fe);
  };
  mock.post('/leave/policies', (req) => {
    const c = ctx(req);
    c.require('leave.policy.manage');
    const b = req.body as LeavePolicy;
    if (!typeByCode(b.type_code)) badRequest('Unknown leave type.');
    if (policyFor(b.type_code)) conflict('DUPLICATE_POLICY', 'A policy already exists for this type — edit it instead.');
    validatePolicy(b);
    const p: LeavePolicy = { ...b, id: newId('lp'), version: 1, updated_at: nowIso() };
    db.insert('leave_policies', p);
    audit(c, 'leave_policy.created', 'leave_policy', p.id, null, p);
    return p;
  });
  mock.patch('/leave/policies/:id', (req) => {
    const c = ctx(req);
    c.require('leave.policy.manage');
    const p = lc.policies().find((x) => x.id === req.params.id) ?? notFound('Policy');
    const merged = { ...p, ...(req.body as Partial<LeavePolicy>) };
    validatePolicy(merged);
    const before = { ...p };
    Object.assign(p, req.body, { id: p.id, type_code: p.type_code, version: p.version + 1, updated_at: nowIso() });
    const t = typeByCode(p.type_code);
    if (t) {
      t.encashable = p.encashable;
      t.half_day_allowed = p.half_day_allowed;
    }
    audit(c, 'leave_policy.updated', 'leave_policy', p.id, before, p);
    return p;
  });

  /* ----- balances & ledger ----- */
  mock.get('/leave/balances/me', (req) => {
    const c = ctx(req);
    expireCompOffs();
    return balancesFor(c.employee);
  });
  mock.get('/leave/balances/:employeeId', (req) => {
    const c = ctx(req);
    const e = mustEmp(req.params.employeeId);
    if (!canSeeEmployee(c, e)) forbidden();
    expireCompOffs();
    return balancesFor(e);
  });
  mock.get('/leave/ledger', (req) => {
    const c = ctx(req);
    const e = mustEmp(req.query.employee_id ?? c.employee.id);
    if (!canSeeEmployee(c, e)) forbidden();
    let rows = lc.ledger().filter((l) => l.employee_id === e.id);
    if (req.query.type_code) rows = rows.filter((l) => l.type_code === req.query.type_code);
    const sorted = [...rows].sort((a, b) => a.timestamp.localeCompare(b.timestamp));
    const run: Record<string, number> = {};
    const withBal = sorted.map((l) => {
      run[l.type_code] = Math.round(((run[l.type_code] ?? 0) + l.delta) * 100) / 100;
      return { ...l, balance_after: run[l.type_code] };
    });
    return paginate(withBal.reverse(), { page_size: '200', ...req.query });
  });
  mock.post('/leave/balance-adjust', (req) => {
    const c = ctx(req);
    c.require('leave.adjust');
    const { employee_id, type_code, delta, reason } = req.body ?? {};
    const e = mustEmp(employee_id);
    if (!inScope(c, e)) forbidden('Employee is outside your scope.');
    if (e.id === c.employee.id) forbidden('You cannot adjust your own balance.');
    if (!typeByCode(type_code)) badRequest('Select a leave type.', { type_code: 'Required' });
    const d = Number(delta);
    if (!d || Number.isNaN(d) || Math.abs(d * 2) % 1 !== 0) badRequest('Delta must be a non-zero multiple of 0.5.', { delta: 'Invalid' });
    if (!reason || String(reason).trim().length < 5) badRequest('A reason (min 5 characters) is required.', { reason: 'Required' });
    const before = balanceFor(e, type_code).balance;
    const row = addLedger({ employee_id: e.id, type_code, delta: d, reason: 'adjust', note: String(reason).trim(), ref: null, actor: c.employee.full_name });
    audit(c, 'leave.balance_adjusted', 'leave_ledger', row.id, { balance: before }, { balance: before + d, delta: d, reason });
    notify(e.id, 'Leave balance adjusted', `${typeByCode(type_code)?.name}: ${d > 0 ? '+' : ''}${d} day(s) — ${reason}`, '/me/leave');
    return { entry: row, balance: balanceFor(e, type_code) };
  });

  /* ----- requests ----- */
  mock.post('/leave/requests/preview', (req) => {
    const c = ctx(req);
    const body = req.body as ApplyInput;
    const e = mustEmp(body.employee_id || c.employee.id);
    if (e.id !== c.employee.id && !canSeeEmployee(c, e)) forbidden();
    const ev = evaluate(c, e, body);
    const okDates = body.start_date && body.end_date && body.end_date >= body.start_date;
    return { ...ev, impact: okDates ? impactView(e.id, body.start_date, body.end_date) : { shifts: [], below_min: [], warnings: [], has_roster: false } } satisfies LeavePreview;
  });
  mock.post('/leave/requests', (req) => apply(ctx(req), req.body));
  mock.get('/leave/requests/mine', (req) => {
    const c = ctx(req);
    let rows = lc.requests().filter((r) => r.employee_id === c.employee.id);
    if (req.query.status) rows = rows.filter((r) => r.status === req.query.status);
    rows = [...rows].sort((a, b) => b.start_date.localeCompare(a.start_date));
    return paginate(rows.map((r) => ({ ...shapeRequest(c, r), can_cancel: canCancel(c, r).ok })), req.query);
  });
  mock.get('/leave/requests/queue', (req) => {
    const c = ctx(req);
    c.require(['leave.approve', 'leave.manage']);
    const status = req.query.status ?? 'pending';
    const scopeAll = req.query.scope === 'all' && c.can(['leave.manage', 'leave.view']);
    let rows = lc.requests().filter((r) => (status === 'all' ? true : r.status === status));
    rows = rows.filter((r) => {
      if (r.employee_id === c.employee.id) return false;
      const e = empById(r.employee_id);
      const a = r.approval_id ? col.approvals().find((x) => x.id === r.approval_id) : undefined;
      const mine = !!a && canDecide(c, a);
      const routedToMe = r.approver_id === c.employee.id || r.decided_by === c.employee.id;
      if (!inScope(c, e) && !routedToMe) return false;
      if (scopeAll || status !== 'pending') return true;
      return mine;
    });
    if (req.query.type_code) rows = rows.filter((r) => r.type_code === req.query.type_code);
    if (req.query.q) rows = rows.filter((r) => textMatch(req.query.q, empById(r.employee_id)?.full_name, empById(r.employee_id)?.employee_code));
    rows = [...rows].sort((a, b) => (status === 'pending' ? a.start_date.localeCompare(b.start_date) : b.updated_at.localeCompare(a.updated_at)));
    return paginate(
      rows.map((r) => {
        const imp = rosterImpact(r.employee_id, r.start_date, r.end_date);
        const a = r.approval_id ? col.approvals().find((x) => x.id === r.approval_id) : undefined;
        return { ...shapeRequest(c, r), shift_count: imp.shifts.length, coverage_risk: imp.below_min.length > 0 ? 'below_min' : imp.warnings.length ? 'warning' : 'ok', can_decide: !!a && canDecide(c, a) };
      }),
      req.query,
    );
  });
  mock.get('/leave/requests/:id', (req) => {
    const c = ctx(req);
    const r = lc.requests().find((x) => x.id === req.params.id) ?? notFound('Leave request');
    if (!canSeeEmployee(c, mustEmp(r.employee_id)) && r.approver_id !== c.employee.id) forbidden();
    return detail(c, r);
  });
  mock.post('/leave/requests/:id/approve', (req) => {
    const c = ctx(req);
    c.require('leave.approve');
    const r = lc.requests().find((x) => x.id === req.params.id) ?? notFound('Leave request');
    if (r.employee_id === c.employee.id) throw new MockError(403, 'SELF_APPROVAL_FORBIDDEN', 'You cannot approve your own leave.');
    if (r.status !== 'pending' || !r.approval_id) conflict('ALREADY_DECIDED', 'This request has already been decided.');
    // re-check balance at decision time (concurrent approvals)
    const e = mustEmp(r.employee_id);
    const p = policyFor(r.type_code);
    const bal = balanceFor(e, r.type_code);
    if (r.type_code !== 'LWP' && bal.balance - r.days < (p?.allow_negative ? -p.negative_limit : 0))
      conflict('INSUFFICIENT_BALANCE', `${e.full_name} no longer has enough ${typeByCode(r.type_code)?.name} balance (${bal.balance}).`);
    r.raise_open_shifts = !!req.body?.raise_open_shifts;
    decideApproval(c, r.approval_id!, 'approved', req.body?.comment || undefined);
    return detail(c, r);
  });
  mock.post('/leave/requests/:id/reject', (req) => {
    const c = ctx(req);
    c.require('leave.approve');
    const r = lc.requests().find((x) => x.id === req.params.id) ?? notFound('Leave request');
    if (r.employee_id === c.employee.id) throw new MockError(403, 'SELF_APPROVAL_FORBIDDEN', 'You cannot decide your own leave.');
    if (r.status !== 'pending' || !r.approval_id) conflict('ALREADY_DECIDED', 'This request has already been decided.');
    const reason = String(req.body?.reason ?? req.body?.comment ?? '').trim();
    if (reason.length < 3) badRequest('A reason is required to reject.', { reason: 'Required' });
    decideApproval(c, r.approval_id!, 'rejected', reason);
    return detail(c, r);
  });
  mock.post('/leave/requests/:id/cancel', (req) => {
    const c = ctx(req);
    const r = lc.requests().find((x) => x.id === req.params.id) ?? notFound('Leave request');
    const chk = canCancel(c, r);
    if (!chk.ok) {
      if (chk.reason === 'PERIOD_LOCKED') throw new MockError(409, 'PERIOD_LOCKED', `Payroll up to ${dayjs(payrollLockDate()).format('DD MMM YYYY')} is locked. Raise a correction with HR — it will be adjusted in the next cycle.`);
      forbidden(chk.reason);
    }
    const before = r.status;
    let restored = 0;
    if (r.status === 'pending') cancelApprovalsFor('leave_request', r.id);
    else {
      addLedger({ employee_id: r.employee_id, type_code: r.type_code, delta: r.days, reason: 'cancel', note: 'Cancelled — balance restored', ref: r.id, actor: c.employee.full_name });
      restored = restoreShiftsForLeave(r.id).length;
    }
    r.status = 'cancelled';
    r.updated_at = nowIso();
    audit(c, 'leave.cancelled', 'leave_request', r.id, { status: before }, { status: 'cancelled', reason: req.body?.reason, shifts_restored: restored });
    if (r.employee_id !== c.employee.id) notify(r.employee_id, 'Your leave was cancelled', req.body?.reason, '/me/leave');
    else if (before === 'approved' && r.approver_id) notify(r.approver_id, 'Approved leave cancelled', `${c.employee.full_name} cancelled ${r.start_date} → ${r.end_date}`, '/leave/calendar');
    return { request: shapeRequest(c, r), shifts_restored: restored };
  });

  /* ----- team calendar ----- */
  mock.get('/leave/calendar/team', (req) => {
    const c = ctx(req);
    const from = req.query.from ?? dayjs().startOf('month').format('YYYY-MM-DD');
    const to = req.query.to ?? dayjs(from).endOf('month').format('YYYY-MM-DD');
    const manager = c.can(['leave.calendar.view', 'leave.view', 'leave.approve']);
    const visible = (e?: Emp) => {
      if (!e) return false;
      if (req.query.department_id && e.department_id !== req.query.department_id) return false;
      if (manager) return inScope(c, e);
      return e.department_id === c.employee.department_id; // team view (names + dates only)
    };
    const entries = lc
      .requests()
      .filter((r) => ['approved', 'pending'].includes(r.status) && r.start_date <= to && r.end_date >= from)
      .filter((r) => visible(empById(r.employee_id)))
      .filter((r) => manager || r.status === 'approved' || r.employee_id === c.employee.id)
      .map((r) => {
        const e = empById(r.employee_id)!;
        const t = typeByCode(r.type_code);
        // no reasons; confidential types shown as generic "Leave" to non-HR
        const hide = !!t?.confidential && !isHr(c) && r.employee_id !== c.employee.id;
        return {
          employee: empRef(e.id)!,
          cadre: e.cadre,
          department_id: e.department_id,
          request_id: r.id,
          type_code: hide ? 'LEAVE' : r.type_code,
          type_name: hide ? 'Leave' : t?.name ?? r.type_code,
          color: hide ? 'gray' : t?.color ?? 'gray',
          status: r.status as 'approved' | 'pending',
          start_date: r.start_date,
          end_date: r.end_date,
          half_day: r.half_day,
        };
      });
    const limits: Record<string, number> = { nurse: 2, doctor: 2, technician: 2 };
    const counts = new Map<string, number>();
    entries.forEach((en) =>
      lDates(en.start_date < from ? from : en.start_date, en.end_date > to ? to : en.end_date).forEach((d) => {
        const k = `${d}|${en.department_id}|${en.cadre}`;
        counts.set(k, (counts.get(k) ?? 0) + 1);
      }),
    );
    const concurrency: { date: string; department_id: string; department: string; cadre: string; count: number; limit: number }[] = [];
    counts.forEach((n, k) => {
      const [date, dep, cadre] = k.split('|') as [string, string, string];
      const limit = limits[cadre] ?? 3;
      if (n >= limit)
        concurrency.push({ date, department_id: dep, department: (col.departments().find((d: any) => d.id === dep) as any)?.name ?? dep, cadre, count: n, limit });
    });
    const facility = req.query.department_id ? (col.departments().find((d: any) => d.id === req.query.department_id) as any)?.facility_id : c.employee.facility_id;
    const holidays = lc.holidays().filter((h) => h.facility_id === (facility ?? c.employee.facility_id) && h.date >= from && h.date <= to).map((h) => ({ date: h.date, name: h.name, type: h.type }));
    return { from, to, entries, concurrency: concurrency.sort((a, b) => a.date.localeCompare(b.date)), holidays };
  });

  /* ----- holidays ----- */
  mock.get('/holidays', (req) => {
    const c = ctx(req);
    const fac = req.query.facility_id ?? c.employee.facility_id;
    const year = Number(req.query.year ?? dayjs().year());
    return lc.holidays().filter((h) => h.facility_id === fac && h.year === year).sort((a, b) => a.date.localeCompare(b.date));
  });
  const checkHoliday = (b: Partial<Holiday>) => {
    const fe: Record<string, string> = {};
    if (!b.facility_id) fe.facility_id = 'Required';
    if (!b.date || !/^\d{4}-\d{2}-\d{2}$/.test(b.date)) fe.date = 'Valid date required';
    if (!b.name || String(b.name).trim().length < 2) fe.name = 'Required';
    if (b.type && !['public', 'optional'].includes(b.type)) fe.type = 'Invalid';
    if (Object.keys(fe).length) badRequest('Please fix the highlighted fields.', fe);
  };
  mock.post('/holidays', (req) => {
    const c = ctx(req);
    c.require('holiday.manage');
    const list: Partial<Holiday>[] = Array.isArray(req.body?.holidays) ? req.body.holidays.map((h: Partial<Holiday>) => ({ facility_id: req.body.facility_id, ...h })) : [req.body];
    const created: Holiday[] = [];
    list.forEach((b) => {
      checkHoliday(b);
      if (lc.holidays().some((h) => h.facility_id === b.facility_id && h.date === b.date)) conflict('DUPLICATE_HOLIDAY', `A holiday already exists on ${b.date} for this facility.`);
      const h: Holiday = { id: newId('hol'), facility_id: b.facility_id!, year: Number(b.date!.slice(0, 4)), date: b.date!, name: String(b.name).trim(), type: (b.type as Holiday['type']) ?? 'public' };
      db.insert('leave_holidays', h);
      created.push(h);
      audit(c, 'holiday.created', 'holiday', h.id, null, h);
    });
    return created.length === 1 ? created[0] : created;
  });
  mock.patch('/holidays/:id', (req) => {
    const c = ctx(req);
    c.require('holiday.manage');
    const h = lc.holidays().find((x) => x.id === req.params.id) ?? notFound('Holiday');
    const merged = { ...h, ...req.body };
    checkHoliday(merged);
    if (lc.holidays().some((x) => x.id !== h.id && x.facility_id === merged.facility_id && x.date === merged.date)) conflict('DUPLICATE_HOLIDAY', 'Another holiday exists on that date.');
    const before = { ...h };
    Object.assign(h, { name: merged.name, date: merged.date, type: merged.type, year: Number(String(merged.date).slice(0, 4)) });
    audit(c, 'holiday.updated', 'holiday', h.id, before, h);
    return h;
  });
  mock.delete('/holidays/:id', (req) => {
    const c = ctx(req);
    c.require('holiday.manage');
    const h = lc.holidays().find((x) => x.id === req.params.id) ?? notFound('Holiday');
    db.remove('leave_holidays', h.id);
    audit(c, 'holiday.deleted', 'holiday', h.id, h, null);
    return { ok: true };
  });
  mock.get('/holidays/weekly-offs', (req) => {
    const c = ctx(req);
    const fac = req.query.facility_id;
    void c;
    return lc.weeklyOffs().filter((w) => !fac || w.facility_id === fac);
  });
  const checkWo = (b: Partial<WeeklyOffPattern>) => {
    if (!b.name || !b.facility_id || !Array.isArray(b.days) || !b.days.length) badRequest('Name, facility and at least one weekly-off day are required.');
  };
  mock.post('/holidays/weekly-offs', (req) => {
    const c = ctx(req);
    c.require('holiday.manage');
    checkWo(req.body);
    const w: WeeklyOffPattern = { id: newId('wo'), name: req.body.name, facility_id: req.body.facility_id, applies_to: req.body.applies_to ?? 'all', days: req.body.days, shift_aware: !!req.body.shift_aware, status: 'active' };
    db.insert('leave_weekly_offs', w);
    audit(c, 'weekly_off.created', 'weekly_off', w.id, null, w);
    return w;
  });
  mock.patch('/holidays/weekly-offs/:id', (req) => {
    const c = ctx(req);
    c.require('holiday.manage');
    const w = lc.weeklyOffs().find((x) => x.id === req.params.id) ?? notFound('Weekly-off pattern');
    checkWo({ ...w, ...req.body });
    const before = { ...w };
    Object.assign(w, req.body, { id: w.id });
    audit(c, 'weekly_off.updated', 'weekly_off', w.id, before, w);
    return w;
  });

  /* ----- comp-off ----- */
  mock.get('/comp-off', (req) => {
    const c = ctx(req);
    expireCompOffs();
    let rows = lc.compOffs().filter((x) => (req.query.mine === 'true' ? x.employee_id === c.employee.id : canSeeEmployee(c, mustEmp(x.employee_id))));
    if (req.query.status) rows = rows.filter((x) => x.status === req.query.status);
    if (req.query.employee_id) rows = rows.filter((x) => x.employee_id === req.query.employee_id);
    return paginate(
      rows.map((x) => ({ ...x, employee: empRef(x.employee_id) })).sort((a, b) => b.earned_on.localeCompare(a.earned_on)),
      req.query,
    );
  });
  mock.post('/comp-off', (req) => {
    const c = ctx(req);
    c.require(['leave.manage', 'leave.approve']);
    const { employee_id, earned_on, earned_ref, days } = req.body ?? {};
    const e = mustEmp(employee_id);
    if (!inScope(c, e)) forbidden('Employee is outside your scope.');
    if (e.id === c.employee.id) forbidden('You cannot grant comp-off to yourself.');
    const d = Number(days);
    if (![0.5, 1].includes(d)) badRequest('Comp-off is granted as 0.5 or 1 day.', { days: 'Invalid' });
    if (!earned_on || earned_on > lToday()) badRequest('Earned date must be today or earlier.', { earned_on: 'Invalid' });
    if (!earned_ref || String(earned_ref).trim().length < 3) badRequest('Describe the extra duty / holiday worked.', { earned_ref: 'Required' });
    if (lc.compOffs().some((x) => x.employee_id === e.id && x.earned_on === earned_on && x.status !== 'expired')) conflict('DUPLICATE_COMPOFF', 'A comp-off already exists for that date.');
    const co = { id: newId('co'), employee_id: e.id, earned_on, earned_ref: String(earned_ref).trim(), days: d, expiry: dayjs(earned_on).add(90, 'day').format('YYYY-MM-DD'), status: 'earned' as const, granted_by: c.employee.id, created_at: nowIso() };
    db.insert('leave_comp_offs', co);
    addLedger({ employee_id: e.id, type_code: 'CO', delta: d, reason: 'compoff', note: `Comp-off for ${co.earned_ref}`, ref: co.id, actor: c.employee.full_name });
    audit(c, 'compoff.earned', 'comp_off', co.id, null, co);
    notify(e.id, 'Comp-off credited', `${d} day(s) for ${co.earned_ref} — use by ${dayjs(co.expiry).format('DD MMM YYYY')}`, '/me/leave');
    return co;
  });
  mock.post('/comp-off/:id/redeem', (req) => {
    const c = ctx(req);
    expireCompOffs();
    const co = lc.compOffs().find((x) => x.id === req.params.id) ?? notFound('Comp-off');
    if (co.employee_id !== c.employee.id) forbidden('You can only redeem your own comp-off.');
    if (co.status === 'expired') throw new MockError(409, 'COMPOFF_EXPIRED', 'This comp-off has lapsed and cannot be redeemed.');
    if (co.status === 'redeemed') conflict('ALREADY_REDEEMED', 'Already redeemed.');
    const date = String(req.body?.date ?? '');
    if (!date) badRequest('Pick the date to take off.', { date: 'Required' });
    if (date > co.expiry) badRequest(`Must be used on or before ${dayjs(co.expiry).format('DD MMM YYYY')}.`);
    const out = apply(c, { type_code: 'CO', start_date: date, end_date: date, half_day: co.days === 0.5, reason: `Redeeming comp-off: ${co.earned_ref}` });
    co.status = 'redeemed';
    co.redeemed_at = nowIso();
    audit(c, 'compoff.redeemed', 'comp_off', co.id, { status: 'earned' }, { status: 'redeemed', request: out.request.id });
    return out;
  });

  /* ----- encashment ----- */
  mock.get('/leave/encashment', (req) => {
    const c = ctx(req);
    let rows = lc.encashments().filter((x) => x.employee_id === c.employee.id || (c.can(['leave.manage', 'leave.view']) && inScope(c, empById(x.employee_id))));
    if (req.query.status) rows = rows.filter((x) => x.status === req.query.status);
    return paginate(
      rows.map((x) => {
        const e = empById(x.employee_id);
        const rate = e ? perDayBasic(e) : '0';
        return { ...x, employee: empRef(x.employee_id), rate_per_day: rate, amount: (Number(rate) * x.days).toFixed(2) };
      }),
      req.query,
    );
  });
  mock.post('/leave/encashment', (req) => {
    const c = ctx(req);
    const { employee_id, type_code, days, reason } = req.body ?? {};
    const e = mustEmp(employee_id || c.employee.id);
    if (e.id !== c.employee.id) {
      c.require('leave.manage');
      if (!inScope(c, e)) forbidden();
    }
    const t = typeByCode(type_code);
    const p = policyFor(type_code);
    if (!t || !p?.encashable) throw new MockError(422, 'NOT_ENCASHABLE', `${t?.name ?? 'This type'} is not encashable.`);
    const d = Number(days);
    if (!(d > 0) || Math.abs(d * 2) % 1 !== 0) badRequest('Enter days in multiples of 0.5.', { days: 'Invalid' });
    const bal = balanceFor(e, type_code);
    if (d > bal.available) conflict('INSUFFICIENT_BALANCE', `Only ${bal.available} day(s) available to encash.`);
    if (reason !== 'exit' && d > p.encash_max_days) badRequest(`At most ${p.encash_max_days} day(s) can be encashed per year.`, { days: 'Too many' });
    if (lc.encashments().some((x) => x.employee_id === e.id && x.status === 'pending')) conflict('DUPLICATE_REQUEST', 'An encashment request is already pending for this employee.');
    const row = { id: newId('enc'), employee_id: e.id, type_code, days: d, rate_basis: 'basic_per_day' as const, reason: reason ?? 'request', status: 'pending' as const, requested_by: c.employee.id, created_at: nowIso() };
    db.insert('leave_encashments', row);
    audit(c, 'leave.encashment_requested', 'encashment', row.id, null, row);
    return { ...row, rate_per_day: perDayBasic(e), amount: (Number(perDayBasic(e)) * d).toFixed(2) };
  });
  const decideEnc = (decision: 'approved' | 'rejected') => (req: MockRequest) => {
    const c = ctx(req);
    c.require('leave.manage');
    const x = lc.encashments().find((r) => r.id === req.params.id) ?? notFound('Encashment');
    if (x.status !== 'pending') conflict('ALREADY_DECIDED', 'Already decided.');
    if (x.employee_id === c.employee.id) throw new MockError(403, 'SELF_APPROVAL_FORBIDDEN', 'You cannot decide your own encashment.');
    const comment = String(req.body?.reason ?? req.body?.comment ?? '').trim();
    if (decision === 'rejected' && comment.length < 3) badRequest('A reason is required to reject.');
    const e = mustEmp(x.employee_id);
    if (decision === 'approved') {
      if (balanceFor(e, x.type_code).available < x.days) conflict('INSUFFICIENT_BALANCE', 'Balance is no longer sufficient.');
      addLedger({ employee_id: e.id, type_code: x.type_code, delta: -x.days, reason: 'encash', note: `Encashed (${x.reason.replace('_', ' ')}) → Payroll`, ref: x.id, actor: c.employee.full_name });
    }
    x.status = decision;
    x.decided_by = c.employee.id;
    x.decision_comment = comment || null;
    audit(c, `leave.encashment_${decision}`, 'encashment', x.id, { status: 'pending' }, { status: decision });
    notify(e.id, `Leave encashment ${decision}`, `${x.days} day(s) ${typeByCode(x.type_code)?.name}${comment ? ` — ${comment}` : ''}`, '/me/leave');
    return x;
  };
  mock.post('/leave/encashment/:id/approve', decideEnc('approved'));
  mock.post('/leave/encashment/:id/reject', decideEnc('rejected'));

  /* ----- reports ----- */
  mock.get('/leave/reports/:key', (req) => {
    const c = ctx(req);
    c.require(['leave.view', 'reports.view', 'leave.manage']);
    const emps = col
      .employees()
      .filter((e) => !['exited', 'pre_joining'].includes(e.status) && inScope(c, e))
      .filter((e) => !req.query.department_id || e.department_id === req.query.department_id)
      .filter((e) => !req.query.facility_id || e.facility_id === req.query.facility_id);
    const types = lc.types().filter((t) => !req.query.type_code || t.code === req.query.type_code);
    const year = Number(req.query.year ?? dayjs().year());
    const dep = (e: Emp) => (col.departments().find((d: any) => d.id === e.department_id) as any)?.name ?? '';
    if (req.params.key === 'balance') {
      const rows = emps.flatMap((e) =>
        types
          .filter((t) => ['CL', 'SL', 'EL', 'CO', 'ACD'].includes(t.code) || req.query.type_code)
          .map((t) => {
            const b = balanceFor(e, t.code);
            return { employee_code: e.employee_code, name: e.full_name, department: dep(e), type: t.code, accrued: b.accrued, used: b.used, pending: b.pending, available: b.available };
          })
          .filter((r) => r.accrued || r.used || r.available),
      );
      return { key: 'balance', rows };
    }
    if (req.params.key === 'availed') {
      const rows = emps.flatMap((e) =>
        types
          .map((t) => {
            const reqs = lc.requests().filter((r) => r.employee_id === e.id && r.type_code === t.code && r.status === 'approved' && r.start_date.startsWith(String(year)));
            const hist = lc.ledger().filter((l) => l.employee_id === e.id && l.type_code === t.code && l.reason === 'leave' && l.ref?.startsWith('hist_') && l.timestamp.startsWith(String(year)));
            const days = reqs.reduce((a, r) => a + r.days, 0) + hist.reduce((a, l) => a - l.delta, 0);
            return { employee_code: e.employee_code, name: e.full_name, department: dep(e), type: t.code, requests: reqs.length + hist.length, days };
          })
          .filter((r) => r.days > 0),
      );
      return { key: 'availed', rows };
    }
    if (req.params.key === 'liability') {
      let total = 0;
      const rows = emps
        .map((e) => {
          const b = balanceFor(e, 'EL');
          const rate = perDayBasic(e);
          const days = Math.max(0, b.balance);
          const amt = Number(rate) * days;
          total += amt;
          return { employee_code: e.employee_code, name: e.full_name, department: dep(e), type: 'EL', days, rate_per_day: rate, amount: amt.toFixed(2) };
        })
        .filter((r) => r.days > 0);
      return { key: 'liability', rows, total: total.toFixed(2) };
    }
    notFound('Report');
  });
}
