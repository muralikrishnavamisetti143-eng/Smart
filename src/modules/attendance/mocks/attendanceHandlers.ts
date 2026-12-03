/** Mock endpoints — Attendance & Geo-fencing (spec 03). */
import { badRequest, conflict, forbidden, mock, MockError, notFound, paginate, textMatch, type MockRequest } from '@/lib/mock/adapter';
import { newId, nowIso } from '@/lib/mock/db';
import { audit, cancelApprovalsFor, col, ctx, empById, empRef, inScope, notify, notifyRole, onApprovalDecision, approverFor, type Ctx, type Emp } from '@/lib/mock/shared';
import { dayjs } from '@/lib/utils';
import { fenceCenter } from '../geo';
import type {
  AttendanceException,
  AttendanceSummary,
  DailyStatus,
  ExceptionType,
  LiveDepartment,
  LiveStaff,
  LiveStatus,
  MapAggregate,
  MapPoint,
  PunchDirection,
  PunchSource,
  RegularizationType,
  ReportColumn,
  ReportKey,
  TeamRow,
  WorkMode,
} from '../types';
import {
  ac,
  addDays,
  attEmployees,
  canSeeLocation,
  counts,
  dailyIndex,
  dateRange,
  dayOfWeek,
  deptName,
  effectiveMode,
  ensureSeeded,
  evaluatePunch,
  eventsFor,
  facilityName,
  FLAG_ENTITY,
  getDaily,
  isLocked,
  isOnLeave,
  locationStatusOf,
  policyFor,
  raiseFlagApproval,
  raiseRegApproval,
  REASON_TEXT,
  recomputeDaily,
  REG_ENTITY,
  REG_TYPE_LABEL,
  REQUIRED,
  RULES,
  serializeDaily,
  serializeEvent,
  serializeReg,
  SHIFTS,
  shiftCodeFor,
  shiftWindow,
  STATUS_CODE,
  syncFlagApprovals,
  todayLocal,
  TZ,
  upsertDailyOverride,
  visibleEvents,
  workDateFor,
  type DailyDoc,
  type EventDoc,
  type FenceDoc,
  type ModeDoc,
  type PeriodDoc,
  type RegDoc,
} from './engine';

const MIN = 60_000;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const WORK_MODES: WorkMode[] = ['office', 'work_from_home', 'hybrid', 'field', 'anywhere'];

function start(req: MockRequest): Ctx {
  ensureSeeded();
  syncFlagApprovals();
  return ctx(req);
}

const scoped = (c: Ctx) => attEmployees().filter((e) => inScope(c, e));

function filterEmps(list: Emp[], q: Record<string, string>) {
  return list.filter(
    (e) =>
      (!q.department_id || e.department_id === q.department_id) &&
      (!q.facility_id || e.facility_id === q.facility_id) &&
      textMatch(q.q, e.full_name, e.employee_code),
  );
}

function rangeFrom(q: Record<string, string>, defBack: number, maxDays = 62) {
  const today = todayLocal();
  const to = q.to && DATE_RE.test(q.to) ? q.to : today;
  const from = q.from && DATE_RE.test(q.from) ? q.from : addDays(to, -defBack);
  if (from > to) badRequest('The start date must be on or before the end date.', { from: 'Invalid range' });
  const days = dateRange(from, to);
  if (days.length > maxDays) badRequest(`Choose a range of at most ${maxDays} days.`);
  return { from, to, days };
}

function summarize(days: DailyDoc[]): AttendanceSummary {
  const s: AttendanceSummary = { present: 0, late: 0, early_out: 0, half_day: 0, absent: 0, on_leave: 0, weekly_off: 0, holiday: 0, worked_hours: 0, ot_hours: 0, ot_pending_hours: 0, late_minutes: 0, regularized: 0 };
  days.forEach((d) => {
    if (['present', 'late', 'early_out', 'in_progress'].includes(d.status)) s.present++;
    if (d.status === 'late') s.late++;
    if (d.status === 'early_out') s.early_out++;
    if (d.status === 'half_day') s.half_day++;
    if (d.status === 'absent') s.absent++;
    if (d.status === 'on_leave') s.on_leave++;
    if (d.status === 'weekly_off') s.weekly_off++;
    if (d.status === 'holiday') s.holiday++;
    s.worked_hours += d.worked_minutes / 60;
    if (d.ot_approved) s.ot_hours += d.ot_minutes / 60;
    else s.ot_pending_hours += d.ot_minutes / 60;
    s.late_minutes += d.late_minutes;
    if (d.regularized) s.regularized++;
  });
  s.worked_hours = Math.round(s.worked_hours * 10) / 10;
  s.ot_hours = Math.round(s.ot_hours * 10) / 10;
  s.ot_pending_hours = Math.round(s.ot_pending_hours * 10) / 10;
  return s;
}

/** Work date the employee is "in" right now (night shift that started yesterday counts). */
function currentWorkDate(emp: Emp) {
  const today = todayLocal();
  const yd = addDays(today, -1);
  if (shiftCodeFor(emp, yd) === 'N') {
    const w = shiftWindow(yd, 'N');
    const open = eventsFor(emp.id, yd).filter(counts);
    const last = open[open.length - 1];
    if (Date.now() < w.end + 2 * 60 * MIN && last?.direction === 'in') return yd;
  }
  return today;
}

function nextDirection(empId: string, date: string): PunchDirection {
  const evs = eventsFor(empId, date).filter(counts);
  return evs[evs.length - 1]?.direction === 'in' ? 'out' : 'in';
}

function regMonthCount(empId: string, date: string) {
  const m = date.slice(0, 7);
  return ac.regs().filter((r) => r.employee_id === empId && r.work_date.startsWith(m) && ['pending', 'approved'].includes(r.status)).length;
}

function canViewEmployee(c: Ctx, emp: Emp) {
  if (emp.id === c.employee.id) return c.can(['self.attendance.view', 'attendance.view']);
  return c.can('attendance.view') && inScope(c, emp);
}

/** Close a shared approval record when decided from this module's own screens. */
function closeApproval(approvalId: string | null, decision: 'approved' | 'rejected', comment: string | undefined, c: Ctx) {
  if (!approvalId) return;
  const a = col.approvals().find((x) => x.id === approvalId);
  if (!a || a.status !== 'pending') return;
  a.status = decision;
  a.decision_comment = comment;
  a.decided_by = c.employee.id;
  a.decided_at = nowIso();
}

/* ------------------------------------------------------------------ */
/* Decisions (shared by own endpoints and the shared approvals inbox)  */
/* ------------------------------------------------------------------ */

function applyRegDecision(reg: RegDoc, decision: 'approved' | 'rejected', comment: string | undefined, c: Ctx) {
  const emp = empById(reg.employee_id);
  if (!emp) notFound('Employee');
  if (decision === 'approved' && isLocked(reg.work_date, emp.facility_id)) throw new MockError(409, 'PERIOD_LOCKED', 'This attendance period is locked. Raise an adjustment in the next open period instead.');
  reg.status = decision;
  reg.decided_by = c.employee.id;
  reg.decided_at = nowIso();
  reg.decision_reason = comment ?? null;
  if (decision === 'approved') {
    const cur = getDaily(emp, reg.work_date);
    upsertDailyOverride(emp, reg.work_date, {
      regularized: true,
      override_times: true,
      first_in: reg.requested_in ?? cur.first_in,
      last_out: reg.requested_out ?? cur.last_out,
    });
  }
  notify(reg.employee_id, `Regularisation ${decision}`, `${REG_TYPE_LABEL[reg.type]} on ${dayjs.utc(reg.work_date).format('DD MMM YYYY')}${comment ? ` — ${comment}` : ''}`, '/me/attendance');
  audit(c, `attendance.regularization.${decision}`, 'regularization', reg.id, { status: 'pending' }, { status: decision, comment });
}

function applyFlagDecision(ev: EventDoc, decision: 'accepted' | 'rejected', comment: string | undefined, c: Ctx) {
  const emp = empById(ev.employee_id);
  if (!emp) notFound('Employee');
  if (isLocked(ev.work_date, emp.facility_id)) throw new MockError(409, 'PERIOD_LOCKED', 'This attendance period is locked.');
  ev.review_status = decision;
  ev.review_reason = comment ?? null;
  ev.reviewed_by = c.employee.id;
  ev.reviewed_at = nowIso();
  recomputeDaily(emp, ev.work_date);
  notify(ev.employee_id, `Flagged punch ${decision}`, decision === 'rejected' ? `Time treated as not worked. ${comment ?? ''}` : 'Your punch has been accepted.', '/me/attendance');
  audit(c, `attendance.flagged.${decision}`, 'attendance_event', ev.id, { review_status: 'pending' }, { review_status: decision, comment });
}

function canDecideFor(c: Ctx, emp: Emp, approverId: string | null) {
  if (emp.id === c.employee.id) return false;
  if (c.role === 'super_admin') return true;
  if (approverId && approverId === c.employee.id) return true;
  return c.can('attendance.regularization.approve') && inScope(c, emp);
}

/* ------------------------------------------------------------------ */
/* Live board                                                           */
/* ------------------------------------------------------------------ */

function liveStatusFor(emp: Emp, now: number, all: EventDoc[]) {
  const today = todayLocal();
  const yd = addDays(today, -1);
  let date = today;
  let code = shiftCodeFor(emp, today);
  if (shiftCodeFor(emp, yd) === 'N' && now < shiftWindow(yd, 'N').end) {
    date = yd;
    code = 'N';
  }
  const mode = effectiveMode(emp.id, date).mode;
  const base = { date, code, mode };
  if (isOnLeave(emp.id, date)) return { ...base, status: 'on_leave' as LiveStatus, onDuty: false, firstIn: null, lastOut: null, late: 0, source: null, flagged: false };
  if (!code) return { ...base, status: 'off_duty' as LiveStatus, onDuty: false, firstIn: null, lastOut: null, late: 0, source: null, flagged: false };
  const w = shiftWindow(date, code);
  const evs = eventsFor(emp.id, date, all).filter(counts);
  const firstIn = evs.find((e) => e.direction === 'in') ?? null;
  const last = evs[evs.length - 1];
  const lastOut = firstIn && last?.direction === 'out' ? last : null;
  const late = firstIn ? Math.max(0, Math.round((Date.parse(firstIn.timestamp) - w.start) / MIN)) : 0;
  let status: LiveStatus;
  if (firstIn && lastOut) status = 'checked_out';
  else if (firstIn) status = late > RULES.grace_minutes ? 'late' : 'present';
  else if (now < w.start + RULES.grace_minutes * MIN) status = 'not_yet_in';
  else status = 'absent';
  return {
    ...base,
    status,
    onDuty: now >= w.start && now < w.end,
    firstIn: firstIn?.timestamp ?? null,
    lastOut: lastOut?.timestamp ?? null,
    late: late > RULES.grace_minutes ? late : 0,
    source: (firstIn?.source ?? null) as PunchSource | null,
    flagged: evs.some((e) => e.validation === 'flagged' && e.review_status === 'pending'),
  };
}

function activeShiftCode(now: number, codes: string[]) {
  const today = todayLocal();
  const yd = addDays(today, -1);
  let best: { code: string; start: number } | null = null;
  codes.forEach((code) => {
    [today, yd].forEach((d) => {
      const w = shiftWindow(d, code);
      if (now >= w.start && now < w.end && (!best || w.start > best.start)) best = { code, start: w.start };
    });
  });
  return (best as { code: string; start: number } | null)?.code ?? null;
}

/* ------------------------------------------------------------------ */
/* Reports                                                             */
/* ------------------------------------------------------------------ */

const hrs = (m: number) => Math.round((m / 60) * 10) / 10;
const fmtT = (iso: string | null) => (iso ? dayjs.utc(iso).tz(TZ).format('HH:mm') : '');

function buildReport(c: Ctx, key: ReportKey, q: Record<string, string>) {
  const { from, to, days } = rangeFrom(q, key === 'daily_register' ? 0 : 29, 62);
  const emps = filterEmps(scoped(c), q);
  const idx = dailyIndex();
  const all = visibleEvents();
  let columns: ReportColumn[] = [];
  let rows: Record<string, string | number | null>[] = [];
  let title = '';
  const empCols: ReportColumn[] = [
    { key: 'employee_code', label: 'Code' },
    { key: 'name', label: 'Employee' },
    { key: 'department', label: 'Department' },
  ];
  const empVals = (e: Emp) => ({ employee_code: e.employee_code, name: e.full_name, department: deptName(e.department_id) });

  switch (key) {
    case 'daily_register': {
      title = 'Daily attendance register';
      columns = [...empCols, { key: 'date', label: 'Date' }, { key: 'shift', label: 'Shift' }, { key: 'in', label: 'In' }, { key: 'out', label: 'Out' }, { key: 'hours', label: 'Hours', align: 'right' }, { key: 'status', label: 'Status' }, { key: 'flags', label: 'Flags' }];
      days.forEach((date) =>
        emps.forEach((e) => {
          const d = getDaily(e, date, idx, all);
          rows.push({ ...empVals(e), date, shift: d.shift_code ? SHIFTS[d.shift_code]!.name : 'Off', in: fmtT(d.first_in), out: fmtT(d.last_out), hours: hrs(d.worked_minutes), status: d.status, flags: d.flags.join(', ') });
        }),
      );
      break;
    }
    case 'late_early': {
      title = 'Late arrivals & early departures';
      columns = [...empCols, { key: 'late_days', label: 'Late days', align: 'right' }, { key: 'late_minutes', label: 'Late minutes', align: 'right' }, { key: 'early_days', label: 'Early-out days', align: 'right' }, { key: 'early_minutes', label: 'Early minutes', align: 'right' }];
      rows = emps.map((e) => {
        const ds = days.map((d) => getDaily(e, d, idx, all));
        return { ...empVals(e), late_days: ds.filter((d) => d.late_minutes > 0).length, late_minutes: ds.reduce((a, d) => a + d.late_minutes, 0), early_days: ds.filter((d) => d.early_minutes > 0).length, early_minutes: ds.reduce((a, d) => a + d.early_minutes, 0) };
      });
      rows = rows.filter((r) => Number(r.late_days) + Number(r.early_days) > 0).sort((a, b) => Number(b.late_minutes) - Number(a.late_minutes));
      break;
    }
    case 'absenteeism': {
      title = 'Absenteeism & LOP';
      columns = [...empCols, { key: 'scheduled', label: 'Scheduled days', align: 'right' }, { key: 'present', label: 'Present', align: 'right' }, { key: 'leave', label: 'Leave', align: 'right' }, { key: 'absent', label: 'Absent (LOP)', align: 'right' }, { key: 'rate', label: 'Absence %', align: 'right' }];
      rows = emps.map((e) => {
        const ds = days.map((d) => getDaily(e, d, idx, all)).filter((d) => !['weekly_off', 'holiday', 'not_yet_in'].includes(d.status));
        const absent = ds.filter((d) => d.status === 'absent').length;
        return { ...empVals(e), scheduled: ds.length, present: ds.filter((d) => ['present', 'late', 'early_out', 'half_day', 'in_progress'].includes(d.status)).length, leave: ds.filter((d) => d.status === 'on_leave').length, absent, rate: ds.length ? Math.round((absent / ds.length) * 1000) / 10 : 0 };
      });
      rows.sort((a, b) => Number(b.absent) - Number(a.absent));
      break;
    }
    case 'overtime': {
      title = 'Overtime';
      columns = [...empCols, { key: 'ot_days', label: 'OT days', align: 'right' }, { key: 'approved_hours', label: 'Approved OT (h)', align: 'right' }, { key: 'pending_hours', label: 'Pending OT (h)', align: 'right' }, { key: 'night_hours', label: 'Night hours', align: 'right' }];
      rows = emps
        .map((e) => {
          const ds = days.map((d) => getDaily(e, d, idx, all));
          return { ...empVals(e), ot_days: ds.filter((d) => d.ot_minutes > 0).length, approved_hours: hrs(ds.filter((d) => d.ot_approved).reduce((a, d) => a + d.ot_minutes, 0)), pending_hours: hrs(ds.filter((d) => !d.ot_approved).reduce((a, d) => a + d.ot_minutes, 0)), night_hours: hrs(ds.reduce((a, d) => a + d.night_minutes, 0)) };
        })
        .filter((r) => r.ot_days > 0 || r.night_hours > 0)
        .sort((a, b) => b.approved_hours - a.approved_hours);
      break;
    }
    case 'muster_roll': {
      title = 'Muster roll';
      const dCols = days.map((d) => ({ key: d, label: dayjs.utc(d).format('DD'), align: 'center' as const }));
      columns = [...empCols, ...dCols, { key: 'P', label: 'P', align: 'right' }, { key: 'A', label: 'A', align: 'right' }, { key: 'L', label: 'L', align: 'right' }, { key: 'WO', label: 'WO', align: 'right' }];
      rows = emps.map((e) => {
        const r: Record<string, string | number | null> = { ...empVals(e), P: 0, A: 0, L: 0, WO: 0 };
        days.forEach((date) => {
          const code = STATUS_CODE[getDaily(e, date, idx, all).status];
          r[date] = code;
          if (code === 'P' || code === 'HD') r.P = Number(r.P) + (code === 'HD' ? 0.5 : 1);
          if (code === 'A') r.A = Number(r.A) + 1;
          if (code === 'L') r.L = Number(r.L) + 1;
          if (code === 'WO') r.WO = Number(r.WO) + 1;
        });
        return r;
      });
      break;
    }
    case 'work_mode_summary': {
      title = 'Work-mode summary';
      columns = [{ key: 'mode', label: 'Work mode' }, { key: 'employees', label: 'Employees', align: 'right' }, { key: 'punches', label: 'Punches', align: 'right' }, { key: 'accepted', label: 'Accepted', align: 'right' }, { key: 'flagged', label: 'Flagged', align: 'right' }, { key: 'rejected', label: 'Rejected', align: 'right' }];
      rows = WORK_MODES.map((mode) => {
        const es = emps.filter((e) => effectiveMode(e.id, to).mode === mode);
        const ids = new Set(es.map((e) => e.id));
        const evs = all.filter((ev) => ids.has(ev.employee_id) && ev.work_date >= from && ev.work_date <= to);
        return { mode: policyFor(mode).label, employees: es.length, punches: evs.length, accepted: evs.filter((x) => x.validation === 'accepted').length, flagged: evs.filter((x) => x.validation === 'flagged').length, rejected: evs.filter((x) => x.validation === 'rejected').length };
      });
      break;
    }
    case 'geofence_exceptions': {
      title = 'Geo-fence exceptions';
      columns = [...empCols, { key: 'date', label: 'Date' }, { key: 'time', label: 'Time' }, { key: 'source', label: 'Source' }, { key: 'result', label: 'Result' }, { key: 'reason', label: 'Reason' }, { key: 'distance', label: 'Distance outside (m)', align: 'right' }, { key: 'review', label: 'Review' }];
      const ids = new Map(emps.map((e) => [e.id, e] as const));
      rows = all
        .filter((ev) => ids.has(ev.employee_id) && ev.work_date >= from && ev.work_date <= to && (ev.validation !== 'accepted' || ev.inside === false))
        .sort((a, b) => b.timestamp.localeCompare(a.timestamp))
        .map((ev) => ({ ...empVals(ids.get(ev.employee_id)!), date: ev.work_date, time: fmtT(ev.timestamp), source: ev.source, result: ev.validation, reason: ev.reason_code ?? '', distance: ev.distance_m ?? null, review: ev.review_status ?? '' }));
      break;
    }
    case 'regularizations': {
      title = 'Regularisation report';
      columns = [...empCols, { key: 'date', label: 'Work date' }, { key: 'type', label: 'Type' }, { key: 'status', label: 'Status' }, { key: 'approver', label: 'Approver' }, { key: 'raised', label: 'Raised on' }, { key: 'decided', label: 'Decided on' }];
      const ids = new Map(emps.map((e) => [e.id, e] as const));
      rows = ac
        .regs()
        .filter((r) => ids.has(r.employee_id) && r.work_date >= from && r.work_date <= to)
        .map((r) => ({ ...empVals(ids.get(r.employee_id)!), date: r.work_date, type: REG_TYPE_LABEL[r.type], status: r.status, approver: empById(r.approver_id)?.full_name ?? 'HR', raised: dayjs.utc(r.created_at).tz(TZ).format('YYYY-MM-DD'), decided: r.decided_at ? dayjs.utc(r.decided_at).tz(TZ).format('YYYY-MM-DD') : '' }));
      break;
    }
    default:
      notFound('Report');
  }
  audit(c, 'attendance.report.run', 'report', key, null, { from, to, rows: rows.length });
  return { key, title, from, to, columns, rows, generated_at: nowIso() };
}

/* ------------------------------------------------------------------ */
/* Registration                                                         */
/* ------------------------------------------------------------------ */

export function registerAttendanceHandlers() {
  onApprovalDecision(REG_ENTITY, (a, decision, comment, c) => {
    const reg = ac.regs().find((r) => r.id === a.entity_id);
    if (reg && reg.status === 'pending') applyRegDecision(reg, decision, comment, c);
  });
  onApprovalDecision(FLAG_ENTITY, (a, decision, comment, c) => {
    const ev = ac.events().find((e) => e.id === a.entity_id);
    if (ev && ev.review_status === 'pending') applyFlagDecision(ev, decision === 'approved' ? 'accepted' : 'rejected', comment, c);
  });

  /* ---------------- Self service ---------------- */

  mock.get('/attendance/me/today', (req) => {
    const c = start(req);
    c.require(['self.attendance.view', 'self.attendance.punch']);
    const emp = c.employee;
    const date = currentWorkDate(emp);
    const code = shiftCodeFor(emp, date);
    const m = effectiveMode(emp.id, date);
    const policy = policyFor(m.mode);
    const precise = canSeeLocation(c);
    const fences = ac.fences().filter((f) => f.status === 'active' && ((f.type === 'facility' && f.facility_id === emp.facility_id) || f.id === m.home_fence_id || m.zone_fence_ids.includes(f.id)));
    return {
      work_date: date,
      employee: empRef(emp.id),
      shift: code ? SHIFTS[code] : null,
      work_mode: {
        mode: m.mode,
        effective_from: m.is_default ? null : m.effective_from,
        is_default: m.is_default,
        today_rule: m.mode === 'hybrid' ? (m.office_days.includes(dayOfWeek(date)) ? 'office' : 'home') : null,
        allowed_sources: policy.allowed_sources,
      },
      record: serializeDaily(getDaily(emp, date), emp),
      events: ac
        .events()
        .filter((e) => e.employee_id === emp.id && e.work_date === date && e.timestamp <= nowIso())
        .sort((a, b) => a.timestamp.localeCompare(b.timestamp))
        .map((e) => serializeEvent(e, precise)),
      next_direction: nextDirection(emp.id, date),
      period_locked: isLocked(date, emp.facility_id),
      accuracy_threshold_m: fences[0]?.accuracy_threshold_m ?? 100,
      fences: fences.map((f) => ({ id: f.id, name: f.name, type: f.type, center: fenceCenter(f), radius_m: f.radius_m ?? (f.polygon ? 60 : null) })),
    };
  });

  mock.post('/attendance/punch', (req) => {
    const c = start(req);
    c.require('self.attendance.punch');
    const b = req.body ?? {};
    const direction = b.direction as PunchDirection;
    if (direction !== 'in' && direction !== 'out') badRequest('Direction must be "in" or "out".', { direction: 'Required' });
    if (!b.client_punch_id) badRequest('client_punch_id is required for idempotent punches.');
    const source: PunchSource = b.source === 'mobile' ? 'mobile' : 'web';
    const emp = c.employee;
    const precise = canSeeLocation(c);

    // Idempotency: a repeated client_punch_id returns the existing event.
    const existing = ac.events().find((e) => e.employee_id === emp.id && e.client_punch_id === b.client_punch_id);
    if (existing) {
      if (existing.validation === 'rejected') throw new MockError(422, existing.reason_code ?? 'REJECTED', existing.reason_code ? REASON_TEXT[existing.reason_code] : 'Punch rejected.');
      return { result: existing.validation, reason_code: existing.reason_code, message: 'This punch was already recorded.', duplicate: true, event: serializeEvent(existing, precise), next_direction: nextDirection(emp.id, existing.work_date) };
    }

    const ts = nowIso();
    const workDate = workDateFor(emp, ts, direction);
    if (isLocked(workDate, emp.facility_id)) throw new MockError(409, 'PERIOD_LOCKED', 'The attendance period for this date is locked.');

    // De-dup: same direction within the window collapses into the earlier punch.
    const recent = eventsFor(emp.id, workDate)
      .filter(counts)
      .find((e) => e.direction === direction && Date.now() - Date.parse(e.timestamp) < RULES.dedup_window_seconds * 1000);
    if (recent) return { result: recent.validation, reason_code: recent.reason_code, message: `You already punched ${direction} a moment ago.`, duplicate: true, event: serializeEvent(recent, precise), next_direction: nextDirection(emp.id, workDate) };

    const loc = b.location && typeof b.location.lat === 'number' && typeof b.location.lng === 'number' ? { lat: b.location.lat, lng: b.location.lng, accuracy_m: Number(b.location.accuracy_m ?? 9999) } : null;
    const mockFlag = !!b.mock_flag;
    const v = evaluatePunch(emp, workDate, source, loc, mockFlag);
    let validation = v.validation;
    let reason = v.reason;
    let message = v.message;
    // Clock integrity: large skew between device and server flags the punch.
    if (validation === 'accepted' && b.device_time && Math.abs(Date.parse(b.device_time) - Date.now()) > RULES.clock_skew_seconds * 1000) {
      validation = 'flagged';
      reason = 'CLOCK_SKEW';
      message = REASON_TEXT.CLOCK_SKEW;
    }
    const ev: EventDoc = {
      id: newId('ev'),
      employee_id: emp.id,
      timestamp: ts,
      work_date: workDate,
      direction,
      source,
      validation,
      reason_code: reason,
      lat: loc ? +loc.lat.toFixed(6) : null,
      lng: loc ? +loc.lng.toFixed(6) : null,
      accuracy_m: loc ? Math.round(loc.accuracy_m) : null,
      mock_flag: mockFlag,
      fence_id: v.fence?.id ?? null,
      inside: v.inside,
      distance_m: v.distance_m,
      client_punch_id: String(b.client_punch_id),
      device_id: null,
      capture_id: null,
      review_status: validation === 'flagged' ? 'pending' : null,
      review_reason: null,
      reviewed_by: null,
      reviewed_at: null,
      approval_id: null,
    };
    ac.events().push(ev);
    audit(c, `attendance.punch.${validation}`, 'attendance_event', ev.id, null, { direction, source, reason });

    if (validation === 'rejected') {
      if (reason === 'MOCK_LOCATION') {
        const attempts = ac.events().filter((e) => e.employee_id === emp.id && e.reason_code === 'MOCK_LOCATION' && Date.now() - Date.parse(e.timestamp) < 7 * 86_400_000).length;
        if (attempts >= 3) notifyRole('hr_manager', 'Repeated mock-location attempts', `${emp.full_name} has ${attempts} mock-location punch attempts this week.`, '/attendance/exceptions');
      }
      throw new MockError(422, reason ?? 'REJECTED', message);
    }
    if (validation === 'flagged') {
      raiseFlagApproval(ev);
      notify(emp.id, 'Punch flagged for approval', message, '/me/attendance');
    }
    if (workDate < todayLocal()) recomputeDaily(emp, workDate);
    return { result: validation, reason_code: reason, message, duplicate: false, event: serializeEvent(ev, precise), next_direction: direction === 'in' ? 'out' : 'in' };
  });

  mock.get('/attendance/me', (req) => {
    const c = start(req);
    c.require('self.attendance.view');
    const emp = c.employee;
    const today = todayLocal();
    const from = req.query.from && DATE_RE.test(req.query.from) ? req.query.from : `${today.slice(0, 7)}-01`;
    const to = req.query.to && DATE_RE.test(req.query.to) ? req.query.to : dayjs.utc(from).endOf('month').format('YYYY-MM-DD');
    const { days } = rangeFrom({ from, to }, 0, 62);
    const idx = dailyIndex();
    const all = visibleEvents();
    const docs = days.map((d) => getDaily(emp, d, idx, all));
    return {
      from,
      to,
      days: docs.map((d) => serializeDaily(d, emp)),
      summary: summarize(docs.filter((d) => d.work_date <= today)),
      regularizations_this_month: regMonthCount(emp.id, today),
      regularization_limit: RULES.regularization_monthly_limit,
    };
  });

  mock.get('/attendance/me/regularizations', (req) => {
    const c = start(req);
    c.require(['self.attendance.view', 'self.regularization.create']);
    const items = ac
      .regs()
      .filter((r) => r.employee_id === c.employee.id && (!req.query.status || req.query.status === 'all' || r.status === req.query.status))
      .sort((a, b) => b.created_at.localeCompare(a.created_at))
      .map((r) => serializeReg(r, c));
    return paginate(items, req.query);
  });

  /* ---------------- Day drill-down ---------------- */

  mock.get('/attendance/days/:employeeId/:date', (req) => {
    const c = start(req);
    const emp = req.params.employeeId === 'me' ? c.employee : empById(req.params.employeeId);
    if (!emp) notFound('Employee');
    if (!canViewEmployee(c, emp)) throw new MockError(403, 'FORBIDDEN', "You cannot view this employee's attendance.");
    const date = req.params.date!;
    if (!DATE_RE.test(date)) badRequest('Invalid date');
    const precise = canSeeLocation(c);
    const d = getDaily(emp, date);
    return {
      employee: empRef(emp.id),
      record: serializeDaily(d, emp),
      events: eventsFor(emp.id, date).map((e) => serializeEvent(e, precise)),
      regularizations: ac.regs().filter((r) => r.employee_id === emp.id && r.work_date === date).map((r) => serializeReg(r, c)),
      location_masked: !precise,
      events_retained: date >= addDays(todayLocal(), -RULES.event_retention_days),
    };
  });

  /* ---------------- Team ---------------- */

  mock.get('/attendance/team', (req) => {
    const c = start(req);
    c.require('attendance.view');
    const { from, to, days } = rangeFrom(req.query, 13, 31);
    const idx = dailyIndex();
    const all = visibleEvents();
    const emps = filterEmps(scoped(c), req.query).sort((a, b) => a.full_name.localeCompare(b.full_name));
    const rows: TeamRow[] = emps.map((e) => {
      const r: TeamRow = {
        employee: { ...empRef(e.id)!, department_id: e.department_id, facility_id: e.facility_id },
        days: {},
        totals: { present: 0, late: 0, absent: 0, on_leave: 0, weekly_off: 0, ot_hours: 0 },
      };
      let ot = 0;
      days.forEach((date) => {
        const d = getDaily(e, date, idx, all);
        r.days[date] = { status: d.status, code: STATUS_CODE[d.status], first_in: d.first_in, last_out: d.last_out, flags: d.flags };
        if (['present', 'late', 'early_out', 'half_day', 'in_progress'].includes(d.status)) r.totals.present++;
        if (d.status === 'late') r.totals.late++;
        if (d.status === 'absent') r.totals.absent++;
        if (d.status === 'on_leave') r.totals.on_leave++;
        if (d.status === 'weekly_off') r.totals.weekly_off++;
        ot += d.ot_approved ? d.ot_minutes : 0;
      });
      r.totals.ot_hours = hrs(ot);
      return r;
    });
    const st = req.query.status as DailyStatus | undefined;
    const filtered = st ? rows.filter((r) => Object.values(r.days).some((d) => d.status === st)) : rows;
    const page = paginate(filtered, { page: req.query.page ?? '1', page_size: req.query.page_size ?? '50' });
    return { from, to, dates: days, rows: page.items, total: page.total };
  });

  mock.post('/attendance/correct', (req) => {
    const c = start(req);
    c.require('attendance.edit');
    const b = req.body ?? {};
    const ids: string[] = Array.isArray(b.employee_ids) ? b.employee_ids : b.employee_id ? [b.employee_id] : [];
    if (!ids.length) badRequest('Select at least one employee.');
    if (!b.work_date || !DATE_RE.test(b.work_date)) badRequest('Work date is required.', { work_date: 'Required' });
    if (b.work_date > todayLocal()) badRequest('Cannot correct a future date.');
    if (!b.reason || String(b.reason).trim().length < 5) badRequest('A documented reason is required (min 5 characters).', { reason: 'Required' });
    if (!b.status && !b.first_in && !b.last_out) badRequest('Provide a status or corrected times.');
    const out = ids.map((id) => {
      const emp = empById(id);
      if (!emp || !inScope(c, emp)) forbidden();
      if (isLocked(b.work_date, emp.facility_id)) throw new MockError(409, 'PERIOD_LOCKED', `The period for ${b.work_date} is locked. Corrections go into the next open period as adjustments.`);
      const before = getDaily(emp, b.work_date);
      const patch: Partial<DailyDoc> = { corrected: true, correction_reason: String(b.reason).trim(), override_status: (b.status as DailyStatus) || null };
      if (b.first_in || b.last_out) Object.assign(patch, { override_times: true, first_in: b.first_in ?? before.first_in, last_out: b.last_out ?? before.last_out });
      const after = upsertDailyOverride(emp, b.work_date, patch);
      audit(c, 'attendance.correct', 'attendance_daily', after.id, { status: before.status, first_in: before.first_in, last_out: before.last_out }, { status: after.status, first_in: after.first_in, last_out: after.last_out, reason: b.reason });
      return serializeDaily(after, emp);
    });
    return { updated: out.length, records: out };
  });

  /* ---------------- Live board ---------------- */

  mock.get('/attendance/live', (req) => {
    const c = start(req);
    c.require('attendance.live');
    const now = Date.now();
    const all = visibleEvents();
    let emps = filterEmps(scoped(c), req.query);
    const staff: LiveStaff[] = [];
    const info = new Map<string, ReturnType<typeof liveStatusFor>>();
    emps.forEach((e) => {
      const s = liveStatusFor(e, now, all);
      if (req.query.shift && s.code !== req.query.shift) return;
      if (req.query.work_mode && s.mode !== req.query.work_mode) return;
      info.set(e.id, s);
      staff.push({
        employee: empRef(e.id)!,
        department_id: e.department_id,
        facility_id: e.facility_id,
        status: s.status,
        shift: s.code ? SHIFTS[s.code]! : null,
        first_in: s.firstIn,
        last_out: s.lastOut,
        late_minutes: s.late,
        work_mode: s.mode,
        source: s.source,
        flagged: s.flagged,
      });
    });
    emps = emps.filter((e) => info.has(e.id));
    const depIds = Array.from(new Set(emps.map((e) => e.department_id)));
    const departments: LiveDepartment[] = depIds.map((dep) => {
      const de = emps.filter((e) => e.department_id === dep);
      const codes = Object.keys(REQUIRED[dep] ?? {});
      const staffCodes = de.map((e) => info.get(e.id)!.code).filter((x): x is string => !!x);
      const active = activeShiftCode(now, Array.from(new Set([...codes, ...staffCodes])));
      const onDuty = de.filter((e) => {
        const s = info.get(e.id)!;
        return s.onDuty && s.code === active;
      });
      const present = onDuty.filter((e) => ['present', 'late'].includes(info.get(e.id)!.status)).length;
      const required = active && REQUIRED[dep]?.[active] !== undefined ? REQUIRED[dep]![active]! : null;
      const cnt = (st: LiveStatus) => de.filter((e) => info.get(e.id)!.status === st).length;
      const facility = de[0]?.facility_id ?? '';
      return {
        department_id: dep,
        department_name: deptName(dep),
        facility_id: facility,
        active_shift: active ? SHIFTS[active]! : null,
        required,
        on_duty: onDuty.length,
        present,
        late: cnt('late'),
        absent: cnt('absent'),
        on_leave: cnt('on_leave'),
        not_yet_in: cnt('not_yet_in'),
        checked_out: cnt('checked_out'),
        below_minimum: required !== null && present < required,
      };
    });
    departments.sort((a, b) => Number(b.below_minimum) - Number(a.below_minimum) || a.department_name.localeCompare(b.department_name));
    const totals = { present: 0, late: 0, absent: 0, on_leave: 0, not_yet_in: 0, checked_out: 0, off_duty: 0 } as Record<LiveStatus, number>;
    staff.forEach((s) => (totals[s.status] += 1));
    return { as_of: nowIso(), departments, staff, totals };
  });

  /* ---------------- Exceptions ---------------- */

  mock.get('/attendance/exceptions', (req) => {
    const c = start(req);
    c.require(['attendance.live', 'attendance.view']);
    const date = req.query.date && DATE_RE.test(req.query.date) ? req.query.date : todayLocal();
    const emps = filterEmps(scoped(c), req.query);
    const ids = new Map(emps.map((e) => [e.id, e] as const));
    const all = visibleEvents();
    const idx = dailyIndex();
    const items: AttendanceException[] = [];
    const canReview = (e: Emp) => e.id !== c.employee.id && (c.role === 'super_admin' || (c.can('attendance.regularization.approve') && inScope(c, e)) || approverFor(e.id) === c.employee.id);

    emps.forEach((e) => {
      const d = getDaily(e, date, idx, all);
      const shift = d.shift_code ? SHIFTS[d.shift_code]! : null;
      if (d.flags.includes('no_show') && d.status === 'absent')
        items.push({ id: `ns_${e.id}_${date}`, type: 'no_show', severity: 'high', employee: empRef(e.id)!, work_date: date, timestamp: shift ? new Date(shiftWindow(date, shift.code).start).toISOString() : null, detail: `Rostered ${shift?.name ?? ''} shift (${shift?.start}–${shift?.end}); no punch past grace.`, can_review: false });
      if (d.late_minutes > 0) items.push({ id: `lt_${e.id}_${date}`, type: 'late', severity: d.late_minutes > 30 ? 'medium' : 'low', employee: empRef(e.id)!, work_date: date, timestamp: d.first_in, detail: `${d.late_minutes} min late for ${shift?.name ?? ''} shift (${shift?.start}).`, can_review: false });
      if (d.flags.includes('missing_out')) items.push({ id: `mp_${e.id}_${date}`, type: 'missing_punch', severity: 'medium', employee: empRef(e.id)!, work_date: date, timestamp: d.first_in, detail: 'Checked in but no check-out recorded. Regularisation needed.', can_review: false });
    });
    // Missing punches from the previous 6 days too (still actionable).
    for (let back = 1; back <= 6; back++) {
      const dd = addDays(date, -back);
      emps.forEach((e) => {
        const d = getDaily(e, dd, idx, all);
        if (d.flags.includes('missing_out') && !d.regularized && !ac.regs().some((r) => r.employee_id === e.id && r.work_date === dd && r.status !== 'rejected'))
          items.push({ id: `mp_${e.id}_${dd}`, type: 'missing_punch', severity: 'medium', employee: empRef(e.id)!, work_date: dd, timestamp: d.first_in, detail: 'Checked in but no check-out recorded. Regularisation needed.', can_review: false });
      });
    }
    all.forEach((ev) => {
      const e = ids.get(ev.employee_id);
      if (!e) return;
      const base = { employee: empRef(e.id)!, work_date: ev.work_date, timestamp: ev.timestamp, event_id: ev.id, review_status: ev.review_status };
      if (ev.validation === 'flagged' && ev.review_status === 'pending') {
        items.push({ ...base, id: `fl_${ev.id}`, type: 'flagged_punch', severity: 'high', detail: `${ev.direction === 'in' ? 'Check-in' : 'Check-out'} via ${ev.source}: ${ev.reason_code ? REASON_TEXT[ev.reason_code] : 'needs review'}${ev.distance_m ? ` (${ev.distance_m} m outside)` : ''}`, can_review: canReview(e) });
        return;
      }
      if (ev.work_date !== date) return;
      if (ev.validation === 'rejected' && ev.reason_code === 'MOCK_LOCATION') items.push({ ...base, id: `mk_${ev.id}`, type: 'mock_location', severity: 'high', detail: 'Mock-location detected — punch rejected and logged.', can_review: false });
      else if (ev.reason_code === 'LOW_ACCURACY') items.push({ ...base, id: `la_${ev.id}`, type: 'low_accuracy', severity: 'low', detail: `GPS accuracy ±${ev.accuracy_m} m exceeded the threshold.`, can_review: false });
      else if (ev.inside === false) items.push({ ...base, id: `of_${ev.id}`, type: 'out_of_fence', severity: 'medium', detail: `Punch ${ev.distance_m ?? '?'} m outside the geo-fence (${ev.validation}).`, can_review: false });
    });
    const type = req.query.type as ExceptionType | undefined;
    const list = (type ? items.filter((i) => i.type === type) : items).sort((a, b) => (b.timestamp ?? '').localeCompare(a.timestamp ?? ''));
    const countsByType = items.reduce<Record<string, number>>((acc, i) => ((acc[i.type] = (acc[i.type] ?? 0) + 1), acc), {});
    return { date, items: list, counts: countsByType };
  });

  mock.post('/attendance/events/:id/review', (req) => {
    const c = start(req);
    const ev = ac.events().find((e) => e.id === req.params.id);
    if (!ev) notFound('Punch');
    const emp = empById(ev.employee_id);
    if (!emp) notFound('Employee');
    if (ev.employee_id === c.employee.id) throw new MockError(403, 'SELF_APPROVAL_FORBIDDEN', 'You cannot review your own punch.');
    if (!(c.role === 'super_admin' || (c.can('attendance.regularization.approve') && inScope(c, emp)) || approverFor(emp.id) === c.employee.id)) throw new MockError(403, 'FORBIDDEN', 'You cannot review this punch.');
    if (ev.validation !== 'flagged' || ev.review_status !== 'pending') conflict('ALREADY_DECIDED', 'This punch has already been reviewed.');
    const decision = req.body?.decision === 'reject' ? 'rejected' : 'accepted';
    const reason = req.body?.reason ? String(req.body.reason).trim() : undefined;
    if (decision === 'rejected' && (!reason || reason.length < 3)) badRequest('A reason is required to reject.', { reason: 'Required' });
    applyFlagDecision(ev, decision, reason, c);
    closeApproval(ev.approval_id, decision === 'accepted' ? 'approved' : 'rejected', reason, c);
    return serializeEvent(ev, canSeeLocation(c));
  });

  /* ---------------- Regularisations ---------------- */

  mock.get('/attendance/regularizations', (req) => {
    const c = start(req);
    const isApproverAnywhere = ac.regs().some((r) => r.approver_id === c.employee.id);
    if (!c.can(['attendance.regularization.approve', 'attendance.view']) && !isApproverAnywhere) forbidden();
    const status = req.query.status ?? 'pending';
    let items = ac.regs().filter((r) => {
      const emp = empById(r.employee_id);
      if (!emp || r.employee_id === c.employee.id) return false;
      return r.approver_id === c.employee.id || (c.can(['attendance.regularization.approve', 'attendance.view']) && inScope(c, emp));
    });
    if (status !== 'all') items = items.filter((r) => r.status === status);
    if (req.query.department_id) items = items.filter((r) => empById(r.employee_id)?.department_id === req.query.department_id);
    if (req.query.q) items = items.filter((r) => {
      const e = empById(r.employee_id);
      return textMatch(req.query.q, e?.full_name, e?.employee_code);
    });
    items.sort((a, b) => (status === 'pending' ? a.created_at.localeCompare(b.created_at) : b.created_at.localeCompare(a.created_at)));
    const result = paginate(items.map((r) => serializeReg(r, c)), req.query);
    return { ...result, pending_count: ac.regs().filter((r) => r.status === 'pending' && r.employee_id !== c.employee.id && (r.approver_id === c.employee.id || (c.can('attendance.regularization.approve') && inScope(c, empById(r.employee_id))))).length };
  });

  mock.post('/attendance/regularizations', (req) => {
    const c = start(req);
    const b = req.body ?? {};
    const targetId: string = b.employee_id || c.employee.id;
    const onBehalf = targetId !== c.employee.id;
    const emp = empById(targetId);
    if (!emp) notFound('Employee');
    if (onBehalf) {
      if (!c.can(['attendance.regularization.approve', 'attendance.edit']) || !inScope(c, emp)) throw new MockError(403, 'FORBIDDEN', 'You cannot raise a regularisation for this employee.');
    } else c.require('self.regularization.create');
    const type = b.type as RegularizationType;
    if (!REG_TYPE_LABEL[type]) badRequest('Choose a regularisation type.', { type: 'Required' });
    if (!b.work_date || !DATE_RE.test(b.work_date)) badRequest('Work date is required.', { work_date: 'Required' });
    const today = todayLocal();
    if (b.work_date > today) badRequest('You cannot regularise a future date.', { work_date: 'Future date' });
    if (b.work_date < addDays(today, -60)) badRequest('Regularisation is allowed for the last 60 days only.', { work_date: 'Too old' });
    const reason = String(b.reason ?? '').trim();
    if (reason.length < 10) badRequest('Please give a reason (at least 10 characters).', { reason: 'Too short' });
    const needIn = ['missed_in', 'missed_both', 'wrong_time', 'off_site'].includes(type);
    const needOut = ['missed_out', 'missed_both', 'wrong_time', 'off_site'].includes(type);
    if (needIn && !b.requested_in) badRequest('Requested check-in time is required.', { requested_in: 'Required' });
    if (needOut && !b.requested_out) badRequest('Requested check-out time is required.', { requested_out: 'Required' });
    if (b.requested_in && b.requested_out && b.requested_out <= b.requested_in) badRequest('Check-out must be after check-in.', { requested_out: 'Must be after check-in' });
    if (isLocked(b.work_date, emp.facility_id)) throw new MockError(409, 'PERIOD_LOCKED', 'This attendance period is locked. Ask HR to raise an adjustment in the next open period.');
    if (ac.regs().some((r) => r.employee_id === emp.id && r.work_date === b.work_date && r.status === 'pending')) conflict('REGULARIZATION_EXISTS', 'A pending regularisation already exists for this date.');
    if (regMonthCount(emp.id, b.work_date) >= RULES.regularization_monthly_limit) throw new MockError(422, 'REGULARIZATION_LIMIT', `Monthly regularisation limit (${RULES.regularization_monthly_limit}) reached for this month.`);
    const d = getDaily(emp, b.work_date);
    const evs = eventsFor(emp.id, b.work_date);
    const reg: RegDoc = {
      id: newId('reg'),
      employee_id: emp.id,
      work_date: b.work_date,
      type,
      original: { first_in: d.first_in, last_out: d.last_out, status: d.status, location_status: evs.length ? locationStatusOf(evs[0]!) : null },
      requested_in: needIn ? b.requested_in : null,
      requested_out: needOut ? b.requested_out : null,
      reason,
      evidence_ref: b.evidence_ref ?? null,
      status: 'pending',
      approver_id: approverFor(emp.id),
      approval_id: null,
      decided_by: null,
      decided_at: null,
      decision_reason: null,
      raised_by: c.employee.id,
      created_at: nowIso(),
    };
    ac.regs().push(reg);
    raiseRegApproval(reg);
    if (onBehalf) notify(emp.id, 'Regularisation raised on your behalf', `${REG_TYPE_LABEL[type]} for ${b.work_date} by ${c.employee.full_name}`, '/me/attendance');
    audit(c, 'attendance.regularization.create', 'regularization', reg.id, null, { work_date: reg.work_date, type, on_behalf: onBehalf });
    return serializeReg(reg, c);
  });

  mock.post('/attendance/regularizations/:id/approve', (req) => {
    const c = start(req);
    const reg = ac.regs().find((r) => r.id === req.params.id);
    if (!reg) notFound('Regularisation');
    const emp = empById(reg.employee_id);
    if (!emp) notFound('Employee');
    if (reg.employee_id === c.employee.id) throw new MockError(403, 'SELF_APPROVAL_FORBIDDEN', 'You cannot approve your own request.');
    if (reg.status !== 'pending') conflict('ALREADY_DECIDED', 'This request has already been decided.');
    if (!canDecideFor(c, emp, reg.approver_id)) throw new MockError(403, 'FORBIDDEN', 'You are not an approver for this request.');
    const decision = req.body?.decision === 'reject' ? 'rejected' : 'approved';
    const reason = req.body?.reason ? String(req.body.reason).trim() : undefined;
    if (decision === 'rejected' && (!reason || reason.length < 3)) badRequest('A reason is required to reject.', { reason: 'Required' });
    applyRegDecision(reg, decision, reason, c);
    closeApproval(reg.approval_id, decision, reason, c);
    return serializeReg(reg, c);
  });

  mock.post('/attendance/regularizations/:id/cancel', (req) => {
    const c = start(req);
    const reg = ac.regs().find((r) => r.id === req.params.id);
    if (!reg) notFound('Regularisation');
    if (reg.employee_id !== c.employee.id && reg.raised_by !== c.employee.id) forbidden();
    if (reg.status !== 'pending') conflict('ALREADY_DECIDED', 'Only pending requests can be withdrawn.');
    reg.status = 'cancelled';
    cancelApprovalsFor(REG_ENTITY, reg.id);
    audit(c, 'attendance.regularization.cancel', 'regularization', reg.id);
    return serializeReg(reg, c);
  });

  /* ---------------- Geo-fences ---------------- */

  const serializeFence = (f: FenceDoc) => ({ ...f, facility_name: facilityName(f.facility_id), employee: empRef(f.employee_id) });

  function validateFence(b: any, partial: boolean) {
    const fe: Record<string, string> = {};
    if (!partial || b.name !== undefined) if (!b.name || String(b.name).trim().length < 3) fe.name = 'Name is required';
    if (!partial || b.type !== undefined) if (!['facility', 'home', 'zone'].includes(b.type)) fe.type = 'Invalid type';
    if (b.type === 'facility' && !b.facility_id) fe.facility_id = 'Facility is required';
    if (b.type === 'home' && !b.employee_id) fe.employee_id = 'Employee is required for a home fence';
    if (b.shape === 'circle' || (!partial && b.shape !== 'polygon')) {
      if (!b.center || typeof b.center.lat !== 'number' || typeof b.center.lng !== 'number') fe.center = 'Centre is required';
      if (!(Number(b.radius_m) >= 20 && Number(b.radius_m) <= 5000)) fe.radius_m = 'Radius must be between 20 m and 5 km';
    }
    if (b.shape === 'polygon' && (!Array.isArray(b.polygon) || b.polygon.length < 3)) fe.polygon = 'Draw at least 3 points';
    if (b.accuracy_threshold_m !== undefined && !(Number(b.accuracy_threshold_m) >= 5 && Number(b.accuracy_threshold_m) <= 500)) fe.accuracy_threshold_m = 'Between 5 and 500 m';
    if (b.effective_from !== undefined && !DATE_RE.test(String(b.effective_from))) fe.effective_from = 'Invalid date';
    if (Object.keys(fe).length) badRequest('Please fix the highlighted fields.', fe);
  }

  mock.get('/attendance/geofences', (req) => {
    const c = start(req);
    c.require('attendance.geofence.manage');
    let items = ac.fences().slice();
    if (req.query.facility_id) items = items.filter((f) => f.facility_id === req.query.facility_id);
    if (req.query.type) items = items.filter((f) => f.type === req.query.type);
    if (req.query.status) items = items.filter((f) => f.status === req.query.status);
    return items.map(serializeFence);
  });

  mock.post('/attendance/geofences', (req) => {
    const c = start(req);
    c.require('attendance.geofence.manage');
    const b = req.body ?? {};
    validateFence(b, false);
    const f: FenceDoc = {
      id: newId('gf'),
      name: String(b.name).trim(),
      type: b.type,
      facility_id: b.facility_id ?? null,
      employee_id: b.employee_id ?? null,
      shape: b.shape === 'polygon' ? 'polygon' : 'circle',
      center: b.shape === 'polygon' ? null : b.center,
      radius_m: b.shape === 'polygon' ? null : Math.round(Number(b.radius_m)),
      polygon: b.shape === 'polygon' ? b.polygon : null,
      accuracy_threshold_m: Number(b.accuracy_threshold_m ?? 50),
      low_accuracy_action: b.low_accuracy_action === 'reject' ? 'reject' : 'flag',
      reject_mock_location: b.reject_mock_location !== false,
      effective_from: b.effective_from ?? todayLocal(),
      status: b.status === 'inactive' ? 'inactive' : 'active',
      updated_at: nowIso(),
      updated_by: c.employee.id,
    };
    ac.fences().push(f);
    audit(c, 'attendance.geofence.create', 'geo_fence', f.id, null, f);
    return serializeFence(f);
  });

  mock.patch('/attendance/geofences/:id', (req) => {
    const c = start(req);
    c.require('attendance.geofence.manage');
    const f = ac.fences().find((x) => x.id === req.params.id);
    if (!f) notFound('Geo-fence');
    const b = { ...f, ...(req.body ?? {}) };
    validateFence(b, false);
    const before = { ...f };
    Object.assign(f, {
      name: String(b.name).trim(),
      facility_id: b.facility_id ?? null,
      employee_id: b.employee_id ?? null,
      shape: b.shape,
      center: b.shape === 'polygon' ? null : b.center,
      radius_m: b.shape === 'polygon' ? null : Math.round(Number(b.radius_m)),
      polygon: b.shape === 'polygon' ? b.polygon : null,
      accuracy_threshold_m: Number(b.accuracy_threshold_m),
      low_accuracy_action: b.low_accuracy_action === 'reject' ? 'reject' : 'flag',
      reject_mock_location: !!b.reject_mock_location,
      effective_from: b.effective_from,
      status: b.status === 'inactive' ? 'inactive' : 'active',
      updated_at: nowIso(),
      updated_by: c.employee.id,
    });
    audit(c, 'attendance.geofence.update', 'geo_fence', f.id, before, f);
    return serializeFence(f);
  });

  /* ---------------- Work modes ---------------- */

  mock.get('/attendance/work-modes', (req) => {
    start(req);
    return ac.policies().map(({ id: _id, ...p }) => p);
  });

  mock.patch('/attendance/work-modes/:mode', (req) => {
    const c = start(req);
    c.require('attendance.geofence.manage');
    const p = ac.policies().find((x) => x.mode === req.params.mode);
    if (!p) notFound('Work-mode policy');
    const b = req.body ?? {};
    const before = { ...p };
    if (b.on_failure) p.on_failure = b.on_failure === 'reject' ? 'reject' : 'flag';
    if (Array.isArray(b.allowed_sources)) {
      if (!b.allowed_sources.length) badRequest('At least one punch source must be allowed.');
      p.allowed_sources = b.allowed_sources;
    }
    if (typeof b.selfie_required === 'boolean') p.selfie_required = b.selfie_required;
    audit(c, 'attendance.workmode_policy.update', 'work_mode_policy', p.mode, before, p);
    const { id: _id, ...rest } = p;
    return rest;
  });

  const serializeAssign = (e: Emp) => {
    const today = todayLocal();
    const m = effectiveMode(e.id, today);
    const future = ac
      .modes()
      .filter((x) => x.employee_id === e.id && x.effective_from > today)
      .sort((a, b) => a.effective_from.localeCompare(b.effective_from))[0];
    return {
      employee: { ...empRef(e.id)!, department_id: e.department_id, facility_id: e.facility_id },
      mode: m.mode,
      home_fence_id: m.home_fence_id,
      home_fence_name: m.home_fence_id ? ac.fences().find((f) => f.id === m.home_fence_id)?.name ?? null : null,
      zone_fence_ids: m.zone_fence_ids,
      office_days: m.office_days,
      effective_from: m.is_default ? null : m.effective_from,
      assigned_by: empById(m.assigned_by)?.full_name ?? null,
      updated_at: m.is_default ? null : m.created_at,
      is_default: m.is_default,
      scheduled_change: future ? { mode: future.mode, effective_from: future.effective_from } : null,
    };
  };

  mock.get('/work-modes/assignments', (req) => {
    const c = start(req);
    c.require(['attendance.edit', 'attendance.geofence.manage']);
    let rows = filterEmps(scoped(c), req.query)
      .sort((a, b) => a.full_name.localeCompare(b.full_name))
      .map(serializeAssign);
    if (req.query.mode) rows = rows.filter((r) => r.mode === req.query.mode);
    const counts = WORK_MODES.reduce<Record<string, number>>((acc, m) => ((acc[m] = rows.filter((r) => r.mode === m).length), acc), {});
    return { ...paginate(rows, req.query), counts };
  });

  function assignMode(c: Ctx, emp: Emp, b: any) {
    const mode = b.mode as WorkMode;
    if (!WORK_MODES.includes(mode)) badRequest('Choose a work mode.', { mode: 'Required' });
    if (!b.effective_from || !DATE_RE.test(b.effective_from)) badRequest('Effective date is required.', { effective_from: 'Required' });
    if (b.effective_from < todayLocal()) badRequest('Work-mode changes cannot be back-dated (past attendance is never altered).', { effective_from: 'Must be today or later' });
    if (mode === 'hybrid' && (!Array.isArray(b.office_days) || !b.office_days.length)) badRequest('Select the office days for hybrid mode.', { office_days: 'Required' });
    if (mode === 'field' && (!Array.isArray(b.zone_fence_ids) || !b.zone_fence_ids.length)) badRequest('Assign at least one field zone.', { zone_fence_ids: 'Required' });
    const doc: ModeDoc = {
      id: newId('wma'),
      employee_id: emp.id,
      mode,
      home_fence_id: ['work_from_home', 'hybrid'].includes(mode) ? b.home_fence_id ?? ac.fences().find((f) => f.type === 'home' && f.employee_id === emp.id)?.id ?? null : null,
      zone_fence_ids: mode === 'field' ? b.zone_fence_ids : [],
      office_days: mode === 'hybrid' ? b.office_days.map(Number) : [1, 2, 3, 4, 5],
      effective_from: b.effective_from,
      assigned_by: c.employee.id,
      created_at: nowIso(),
    };
    // Same-date assignment replaces the earlier one (history kept for other dates).
    const mods = ac.modes();
    for (let i = mods.length - 1; i >= 0; i--) if (mods[i]!.employee_id === emp.id && mods[i]!.effective_from === doc.effective_from) mods.splice(i, 1);
    mods.push(doc);
    audit(c, 'attendance.workmode.assign', 'employee_work_mode', emp.id, null, doc);
    return doc;
  }

  mock.put('/work-modes/assignments/:employeeId', (req) => {
    const c = start(req);
    c.require('attendance.edit');
    const emp = empById(req.params.employeeId);
    if (!emp || !inScope(c, emp)) notFound('Employee');
    assignMode(c, emp, req.body ?? {});
    return serializeAssign(emp);
  });

  mock.post('/work-modes/assignments/bulk', (req) => {
    const c = start(req);
    c.require('attendance.edit');
    const b = req.body ?? {};
    let emps: Emp[] = [];
    if (Array.isArray(b.employee_ids) && b.employee_ids.length) emps = b.employee_ids.map((id: string) => empById(id)).filter((e: Emp | undefined): e is Emp => !!e && inScope(c, e));
    else if (b.department_id) emps = scoped(c).filter((e) => e.department_id === b.department_id);
    if (!emps.length) badRequest('Select employees or a department.');
    emps.forEach((e) => assignMode(c, e, b));
    return { updated: emps.length };
  });

  /* ---------------- Punch-location map ---------------- */

  mock.get('/attendance/map', (req) => {
    const c = start(req);
    c.require(['attendance.live', 'attendance.geofence.manage']);
    const date = req.query.date && DATE_RE.test(req.query.date) ? req.query.date : todayLocal();
    const precise = canSeeLocation(c);
    const emps = new Map(filterEmps(scoped(c), req.query).map((e) => [e.id, e] as const));
    const evs = visibleEvents().filter((e) => e.work_date === date && e.lat !== null && e.lng !== null && emps.has(e.employee_id));
    const points: MapPoint[] = precise
      ? evs.map((e) => ({ id: e.id, employee: empRef(e.employee_id), timestamp: e.timestamp, direction: e.direction, validation: e.validation, source: e.source, inside: e.inside, lat: e.lat!, lng: e.lng! }))
      : [];
    const aggregates: MapAggregate[] = [];
    const facs = col.facilities() as any[];
    facs.forEach((f) => {
      if (req.query.facility_id && f.id !== req.query.facility_id) return;
      const fe = evs.filter((e) => emps.get(e.employee_id)?.facility_id === f.id);
      const fence = ac.fences().find((x) => x.type === 'facility' && x.facility_id === f.id);
      const center = fence ? fenceCenter(fence) : f.geofence?.center;
      if (!center) return;
      aggregates.push({ facility_id: f.id, facility_name: f.name, lat: center.lat, lng: center.lng, inside: fe.filter((e) => e.inside === true).length, outside: fe.filter((e) => e.inside === false).length, flagged: fe.filter((e) => e.validation === 'flagged').length, total: fe.length });
    });
    const fences = ac
      .fences()
      .filter((f) => f.status === 'active' && (precise || f.type !== 'home') && (!req.query.facility_id || f.facility_id === req.query.facility_id || f.type === 'home'))
      .map(serializeFence);
    audit(c, 'attendance.map.view', 'punch_map', date, null, { precise });
    return { date, precise, points, aggregates, fences };
  });

  /* ---------------- Periods ---------------- */

  const periodStats = (period: string, scope: string) => {
    const emps = attEmployees().filter((e) => scope === 'all' || e.facility_id === scope);
    const ids = new Set(emps.map((e) => e.id));
    return {
      employees: emps.length,
      pending_regularizations: ac.regs().filter((r) => r.status === 'pending' && r.work_date.startsWith(period) && ids.has(r.employee_id)).length,
      pending_flagged: ac.events().filter((e) => e.validation === 'flagged' && e.review_status === 'pending' && e.work_date.startsWith(period) && ids.has(e.employee_id)).length,
      missing_punches: ac.daily().filter((d) => d.work_date.startsWith(period) && ids.has(d.employee_id) && d.flags.includes('missing_out') && !d.regularized).length,
    };
  };

  const serializePeriod = (p: PeriodDoc) => {
    const first = `${p.period}-01`;
    return {
      ...p,
      label: dayjs.utc(first).format('MMMM YYYY'),
      start_date: first,
      end_date: dayjs.utc(first).endOf('month').format('YYYY-MM-DD'),
      facility_name: p.facility_scope === 'all' ? 'All facilities' : facilityName(p.facility_scope),
      locked_by: empRef(p.locked_by),
      stats: periodStats(p.period, p.facility_scope),
    };
  };

  mock.get('/attendance/periods', (req) => {
    const c = start(req);
    c.require(['attendance.lock', 'attendance.view']);
    return ac
      .periods()
      .slice()
      .sort((a, b) => b.period.localeCompare(a.period) || a.facility_scope.localeCompare(b.facility_scope))
      .map(serializePeriod);
  });

  mock.post('/attendance/periods/:period/lock', (req) => {
    const c = start(req);
    c.require('attendance.lock');
    const period = req.params.period!;
    if (!/^\d{4}-\d{2}$/.test(period)) badRequest('Invalid period');
    const scope = req.body?.facility_scope || 'all';
    const end = dayjs.utc(`${period}-01`).endOf('month').format('YYYY-MM-DD');
    if (end >= todayLocal()) throw new MockError(422, 'PERIOD_NOT_ENDED', 'A period can only be locked after its last day.');
    const stats = periodStats(period, scope);
    if ((stats.pending_regularizations || stats.pending_flagged) && !req.body?.force) throw new MockError(409, 'PENDING_ITEMS', `${stats.pending_regularizations} regularisation(s) and ${stats.pending_flagged} flagged punch(es) are still pending.`);
    let p = ac.periods().find((x) => x.period === period && x.facility_scope === scope);
    if (!p) {
      p = { id: `${period}:${scope}`, period, facility_scope: scope, status: 'open', locked_at: null, locked_by: null, unlocked_at: null, unlock_reason: null };
      ac.periods().push(p);
    }
    if (p.status === 'locked') conflict('PERIOD_LOCKED', 'This period is already locked.');
    // Finalise dailies for the period before locking.
    const emps = attEmployees().filter((e) => scope === 'all' || e.facility_id === scope);
    const idx = dailyIndex();
    dateRange(`${period}-01`, end).forEach((d) => emps.forEach((e) => getDaily(e, d, idx)));
    p.status = 'locked';
    p.locked_at = nowIso();
    p.locked_by = c.employee.id;
    notifyRole('payroll_officer', 'Attendance period locked', `${dayjs.utc(`${period}-01`).format('MMMM YYYY')} (${scope === 'all' ? 'all facilities' : facilityName(scope)}) is locked and ready for payroll.`, '/attendance/periods');
    notifyRole('hr_manager', 'Attendance period locked', `${dayjs.utc(`${period}-01`).format('MMMM YYYY')} locked by ${c.employee.full_name}.`, '/attendance/periods');
    audit(c, 'attendance.period.locked', 'attendance_period', p.id, { status: 'open' }, { status: 'locked' });
    return serializePeriod(p);
  });

  mock.post('/attendance/periods/:period/unlock', (req) => {
    const c = start(req);
    c.require('attendance.lock');
    const scope = req.body?.facility_scope || 'all';
    const p = ac.periods().find((x) => x.period === req.params.period && x.facility_scope === scope);
    if (!p) notFound('Period');
    if (p.status !== 'locked') conflict('PERIOD_OPEN', 'This period is not locked.');
    const reason = String(req.body?.reason ?? '').trim();
    if (reason.length < 5) badRequest('A reason is required to unlock (min 5 characters).', { reason: 'Required' });
    p.status = 'open';
    p.unlocked_at = nowIso();
    p.unlock_reason = reason;
    notifyRole('payroll_officer', 'Attendance period re-opened', `${dayjs.utc(`${p.period}-01`).format('MMMM YYYY')}: ${reason}`, '/attendance/periods');
    audit(c, 'attendance.period.unlocked', 'attendance_period', p.id, { status: 'locked' }, { status: 'open', reason });
    return serializePeriod(p);
  });

  /* ---------------- Reports ---------------- */

  mock.get('/attendance/reports/:key', (req) => {
    const c = start(req);
    c.require(['attendance.view', 'reports.view']);
    return buildReport(c, req.params.key as ReportKey, req.query);
  });
}
