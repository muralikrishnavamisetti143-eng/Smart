/** Mock API handlers for module: roster. Registered once by src/lib/mock/handlers/index.ts. */
import { badRequest, conflict, forbidden, mock, MockError, notFound, paginate } from '@/lib/mock/adapter';
import { db, newId, nowIso } from '@/lib/mock/db';
import {
  approverFor,
  audit,
  cancelApprovalsFor,
  canDecide,
  col,
  createApproval,
  ctx,
  decideApproval,
  empById,
  empRef,
  notify,
  onApprovalDecision,
  type Approval,
  type Ctx,
} from '@/lib/mock/shared';
import { dayjs } from '@/lib/utils';
import { approvedLeaveDates, holidayOn } from '@/modules/leave/store';
import {
  addDays,
  blockedReason,
  coverageCell,
  datesBetween,
  departmentStaff,
  employeeSlots,
  fatigue,
  isNightShift,
  isWeekend,
  rc,
  rosterCoverage,
  ruledShiftCodes,
  ruleFor,
  shiftByCode,
  shiftHours,
  todayStr,
  validateRoster,
  validateSlot,
  weekStart,
} from './store';
import type {
  Assignment,
  CoverageRule,
  GenerateProposal,
  MyShift,
  OnCallSchedule,
  OpenShift,
  RosterDetail,
  Roster,
  RuleIssue,
  Shift,
  SwapRequest,
} from './types';

type Dep = { id: string; facility_id: string; name: string; head_id: string | null };
const depOf = (id?: string | null) => (col.departments() as unknown as Dep[]).find((d) => d.id === id);

function deptVisible(c: Ctx, depId: string) {
  const d = depOf(depId);
  if (!d) return false;
  if (c.scope === 'all') return true;
  if (c.scope === 'facility') return d.facility_id === c.employee.facility_id;
  return depId === c.employee.department_id;
}
const canEditDept = (c: Ctx, depId: string) => c.can('roster.edit') && deptVisible(c, depId);
const canOverride = (c: Ctx, depId: string) => c.can('roster.publish') && deptVisible(c, depId);

function getRoster(id: string) {
  const r = rc.rosters().find((x) => x.id === id);
  if (!r) notFound('Roster');
  return r;
}

function ruleError(issues: RuleIssue[], allowOverride: boolean): never {
  const first = issues[0]!;
  const overridable = issues.every((i) => i.overridable);
  throw new MockError(422, first.code, issues.map((i) => i.message).join(' · '), {
    override: overridable && allowOverride ? 'allowed' : 'not_allowed',
    codes: Array.from(new Set(issues.map((i) => i.code))).join(','),
  });
}

function logChange(c: Ctx | null, r: Roster, summary: string) {
  r.version += 1;
  r.updated_at = nowIso();
  rc.changes().unshift({ id: newId('rch'), roster_id: r.id, at: nowIso(), actor: c?.employee.full_name ?? 'System', summary });
}

const fmtD = (d: string) => dayjs(d).format('ddd DD MMM');

function withRosterExtras(r: Roster): Roster {
  const items = rc.assignments().filter((a) => a.roster_id === r.id && a.status === 'scheduled');
  return {
    ...r,
    department_name: depOf(r.department_id)?.name,
    assignment_count: items.length,
    below_min_count: rosterCoverage(r, items).filter((x) => x.state === 'below_min').length,
    staff_count: departmentStaff(r.department_id).length,
  };
}

function rosterDetail(c: Ctx, r: Roster): RosterDetail {
  const dates = datesBetween(r.start_date, r.end_date);
  const assignments = rc.assignments().filter((a) => a.roster_id === r.id);
  const scheduled = assignments.filter((a) => a.status === 'scheduled');
  const staff = departmentStaff(r.department_id).map((e) => {
    const mine = scheduled.filter((a) => a.employee_id === e.id);
    const shifts = mine.map((a) => shiftByCode(a.shift_code));
    return {
      employee: empRef(e.id)!,
      designation_id: e.designation_id,
      cadre: e.cadre,
      status: e.status,
      blocked: !!blockedReason(e),
      blocked_reason: blockedReason(e),
      leave_dates: Array.from(approvedLeaveDates(e.id, r.start_date, r.end_date).keys()),
      stats: {
        shifts: mine.length,
        nights: shifts.filter((s) => isNightShift(s)).length,
        weekends: mine.filter((a) => isWeekend(a.date)).length,
        hours: Math.round(shifts.reduce((t, s) => t + (s && s.type !== 'on_call' ? s.hours : 0), 0) * 10) / 10,
      },
    };
  });
  const { blockers, warnings } = validateRoster(r);
  const fac = depOf(r.department_id)?.facility_id ?? 'fac_main';
  return {
    roster: withRosterExtras(r),
    dates,
    staff,
    assignments,
    shifts: rc.shifts().filter((s) => s.status === 'active'),
    coverage: rosterCoverage(r),
    issues: [...blockers, ...warnings],
    holidays: dates.map((d) => ({ d, h: holidayOn(fac, d) })).filter((x) => x.h).map((x) => ({ date: x.d, name: x.h!.name })),
    can_edit: canEditDept(c, r.department_id),
    can_publish: c.can('roster.publish') && deptVisible(c, r.department_id),
    can_override: canOverride(c, r.department_id),
    changes: rc.changes().filter((x) => x.roster_id === r.id).slice(0, 30),
  };
}

/* ------------------------------------------------------------------ */
/* Shift validation                                                    */
/* ------------------------------------------------------------------ */
const hhmm = /^([01]\d|2[0-3]):[0-5]\d$/;
function validateShift(b: Partial<Shift>, existingId?: string) {
  const fe: Record<string, string> = {};
  if (!b.code || !/^[A-Z0-9]{2,6}$/.test(b.code)) fe.code = 'Code must be 2–6 upper-case letters/digits';
  if (!b.name?.trim()) fe.name = 'Name is required';
  if (!b.start || !hhmm.test(b.start)) fe.start = 'Start time HH:mm';
  if (!b.end || !hhmm.test(b.end)) fe.end = 'End time HH:mm';
  if (b.code && rc.shifts().some((s) => s.code === b.code && s.id !== existingId)) fe.code = 'A shift with this code already exists';
  if (b.start && b.end && hhmm.test(b.start) && hhmm.test(b.end)) {
    const after = b.end > b.start;
    if (!after && !b.crosses_midnight) fe.end = 'End must be after start, or mark the shift as crossing midnight';
    if (after && b.crosses_midnight) fe.crosses_midnight = 'Shift ends after it starts on the same day — it does not cross midnight';
    if (b.type === 'split') {
      if (!b.second_start || !b.second_end || !hhmm.test(b.second_start) || !hhmm.test(b.second_end)) fe.second_start = 'Split shifts need a second block';
      else if (b.second_start < b.end) fe.second_start = 'Second block must start after the first block ends';
      else if (b.second_end <= b.second_start) fe.second_end = 'Second block end must be after its start';
    }
    const total = shiftHours({ start: b.start, end: b.end, second_start: b.second_start, second_end: b.second_end, crosses_midnight: !!b.crosses_midnight, breaks: [] }) * 60;
    if ((b.grace_minutes ?? 0) > total / 4) fe.grace_minutes = 'Grace period is more than a quarter of the shift';
    const brk = (b.breaks ?? []).reduce((a, x) => a + (x.minutes || 0), 0);
    if (brk > total / 3) fe.breaks = 'Breaks exceed a third of the shift';
  }
  if (b.night_window && (!hhmm.test(b.night_window.start) || !hhmm.test(b.night_window.end))) fe.night_window = 'Night window HH:mm–HH:mm';
  if ((b.differentials ?? []).some((d) => !d.component_code?.trim())) fe.differentials = 'Each differential must map to a payroll component';
  if (b.differential && !(b.differentials ?? []).length) fe.differentials = 'Add at least one differential mapped to a payroll component';
  if (Object.keys(fe).length) badRequest('Please fix the highlighted fields.', fe);
}

/* ------------------------------------------------------------------ */
/* Auto-schedule / rotation                                            */
/* ------------------------------------------------------------------ */
type Slot = { employee_id: string; date: string; shift_code: string };
const ROTATION_ANCHOR = '2026-01-05'; // a Monday — keeps rotation continuous across rosters

function generateProposal(r: Roster, mode: 'rotation' | 'auto', patternId: string | undefined, keepExisting: boolean): GenerateProposal {
  const dates = datesBetween(r.start_date, r.end_date);
  const staffAll = departmentStaff(r.department_id);
  const staff = staffAll.filter((e) => !blockedReason(e));
  const existing = rc.assignments().filter((a) => a.roster_id === r.id && a.status === 'scheduled');
  const proposed: Slot[] = keepExisting ? existing.map((a) => ({ employee_id: a.employee_id, date: a.date, shift_code: a.shift_code })) : [];
  const unmet: GenerateProposal['unmet'] = [];
  const explanations: string[] = [];
  staffAll.filter((e) => blockedReason(e)).forEach((e) => explanations.push(`${e.full_name} excluded — ${blockedReason(e)}`));
  const external = (empId: string) => {
    const ids = new Set(existing.map((a) => a.id));
    return employeeSlots(empId).filter((x) => !ids.has((x as Assignment).id) && (x.date < r.start_date || x.date > r.end_date));
  };
  const onLeave = (empId: string, d: string) => approvedLeaveDates(empId, d, d).size > 0;
  const has = (empId: string, d: string) => proposed.some((p) => p.employee_id === empId && p.date === d);
  const othersOf = (empId: string) => [...proposed.filter((p) => p.employee_id === empId), ...external(empId)];
  const leaveNoted = new Set<string>();
  const noteLeave = (empId: string, d: string) => {
    const k = `${empId}${d}`;
    if (leaveNoted.has(k)) return;
    leaveNoted.add(k);
    explanations.push(`${empById(empId)?.full_name} not rostered on ${fmtD(d)} — approved leave`);
  };

  if (mode === 'rotation') {
    const p = rc.patterns().find((x) => x.id === patternId);
    if (!p) badRequest('Choose a rotation pattern', { pattern_id: 'Required' });
    const seq = p.sequence;
    explanations.push(`Applied "${p.name}" to ${staff.length} staff, staggered so each person starts at a different step of the ${seq.length}-day cycle.`);
    staff.forEach((e, i) => {
      const offset = Math.floor((i * seq.length) / Math.max(1, staff.length));
      dates.forEach((d) => {
        if (has(e.id, d)) return;
        const code = seq[(((dayjs(d).diff(ROTATION_ANCHOR, 'day') + offset) % seq.length) + seq.length) % seq.length]!;
        if (code === 'OFF' || !shiftByCode(code)) return;
        if (onLeave(e.id, d)) return noteLeave(e.id, d);
        const issues = validateSlot({ employee_id: e.id, date: d, shift_code: code }, othersOf(e.id), { checkLeave: false }).filter((x) => x.severity === 'blocker');
        if (issues.length) {
          explanations.push(`Skipped ${e.full_name} ${code} on ${fmtD(d)}: ${issues[0]!.message}`);
          return;
        }
        proposed.push({ employee_id: e.id, date: d, shift_code: code });
      });
    });
    // report coverage gaps that the rotation leaves
    rosterCoverage(r, proposed)
      .filter((c) => c.state === 'below_min')
      .forEach((c) => unmet.push({ date: c.date, shift_code: c.shift_code, message: c.message ?? 'Below minimum' }));
  } else {
    const codes = ruledShiftCodes(r.department_id).sort((a, b) => (shiftByCode(a)?.start ?? '').localeCompare(shiftByCode(b)?.start ?? ''));
    explanations.push('Auto-schedule fills each shift up to its minimum headcount and required skills, preferring staff with the fewest nights and hours so far, and never breaking rest, consecutive-night, hour-cap or leave rules.');
    const statsOf = (empId: string) => {
      const mine = proposed.filter((p) => p.employee_id === empId);
      return {
        nights: mine.filter((p) => isNightShift(shiftByCode(p.shift_code))).length,
        hours: mine.reduce((t, p) => t + (shiftByCode(p.shift_code)?.hours ?? 0), 0),
      };
    };
    dates.forEach((d) => {
      codes.forEach((code) => {
        const rule = ruleFor(r.department_id, code, d);
        if (!rule) return;
        const s = shiftByCode(code);
        const assigned = () => proposed.filter((p) => p.date === d && p.shift_code === code).map((p) => empById(p.employee_id)!);
        const pick = (filter: (e: (typeof staff)[number]) => boolean, why: string) => {
          const cands = staff
            .filter((e) => filter(e) && !has(e.id, d))
            .filter((e) => {
              if (onLeave(e.id, d)) {
                noteLeave(e.id, d);
                return false;
              }
              return validateSlot({ employee_id: e.id, date: d, shift_code: code }, othersOf(e.id), { checkLeave: false }).every((x) => x.severity !== 'blocker');
            })
            .map((e) => ({ e, st: statsOf(e.id) }))
            .sort((a, b) => (isNightShift(s) ? a.st.nights - b.st.nights : 0) || a.st.hours - b.st.hours || a.e.full_name.localeCompare(b.e.full_name));
          const best = cands[0];
          if (!best) return false;
          proposed.push({ employee_id: best.e.id, date: d, shift_code: code });
          explanations.push(`${fmtD(d)} ${code}: ${best.e.full_name} (${why}; ${best.st.nights} nights, ${best.st.hours} h so far)`);
          return true;
        };
        for (const req of rule.skill_mix) {
          const matches = (e: { designation_id: string; cadre: string }) => (!req.designation_ids?.length || req.designation_ids.includes(e.designation_id)) && (!req.cadre || e.cadre === req.cadre);
          while (assigned().filter(matches).length < req.count) {
            if (!pick(matches, `required ${req.label}`)) {
              unmet.push({ date: d, shift_code: code, message: `No eligible ${req.label} available without breaking a rule` });
              break;
            }
          }
        }
        while (assigned().length < rule.min_headcount) {
          if (!pick(() => true, 'fewest nights / hours')) {
            unmet.push({ date: d, shift_code: code, message: `Only ${assigned().length} of ${rule.min_headcount} could be rostered — remaining staff on leave, blocked or would break rest / caps` });
            break;
          }
        }
      });
    });
  }

  const key = (x: Slot) => `${x.employee_id}|${x.date}`;
  const exMap = new Map(existing.map((a) => [key(a), a]));
  const prMap = new Map(proposed.map((p) => [key(p), p]));
  const nm = (id: string) => empById(id)?.full_name ?? id;
  const diff: GenerateProposal['diff'] = { added: [], removed: [], changed: [] };
  prMap.forEach((p, k) => {
    const ex = exMap.get(k);
    if (!ex) diff.added.push({ ...p, employee_name: nm(p.employee_id) });
    else if (ex.shift_code !== p.shift_code) diff.changed.push({ employee_id: p.employee_id, employee_name: nm(p.employee_id), date: p.date, from: ex.shift_code, to: p.shift_code });
  });
  exMap.forEach((ex, k) => {
    if (!prMap.has(k)) diff.removed.push({ employee_id: ex.employee_id, employee_name: nm(ex.employee_id), date: ex.date, shift_code: ex.shift_code });
  });
  const sortD = <T extends { date: string }>(a: T[]) => a.sort((x, y) => x.date.localeCompare(y.date));
  sortD(diff.added);
  sortD(diff.removed);
  sortD(diff.changed);
  return {
    id: newId('job'),
    roster_id: r.id,
    mode,
    status: 'completed',
    base_version: r.version,
    proposed,
    diff,
    unmet,
    explanations: explanations.slice(0, 60),
    created_at: nowIso(),
  };
}

/* ------------------------------------------------------------------ */
/* Swaps                                                               */
/* ------------------------------------------------------------------ */
function swapIssues(s: SwapRequest): RuleIssue[] {
  const fa = rc.assignments().find((a) => a.id === s.from_assignment_id);
  const ta = rc.assignments().find((a) => a.id === s.to_assignment_id);
  if (!fa || !ta || fa.status !== 'scheduled' || ta.status !== 'scheduled' || fa.employee_id !== s.from_emp || ta.employee_id !== s.to_emp)
    return [{ code: 'DOUBLE_BOOKED', message: 'One of the shifts has changed since the swap was requested.', severity: 'blocker', overridable: false }];
  const issues: RuleIssue[] = [];
  const aOthers = employeeSlots(s.from_emp).filter((x) => (x as Assignment).id !== fa.id);
  const bOthers = employeeSlots(s.to_emp).filter((x) => (x as Assignment).id !== ta.id);
  issues.push(...validateSlot({ employee_id: s.from_emp, date: ta.date, shift_code: ta.shift_code }, aOthers));
  issues.push(...validateSlot({ employee_id: s.to_emp, date: fa.date, shift_code: fa.shift_code }, bOthers));
  // coverage after the swap
  const dep = s.department_id;
  const list = rc
    .assignments()
    .filter((a) => a.status === 'scheduled' && rc.rosters().find((r) => r.id === a.roster_id)?.department_id === dep)
    .map((a) => (a.id === fa.id ? { ...a, employee_id: s.to_emp } : a.id === ta.id ? { ...a, employee_id: s.from_emp } : a));
  [
    [fa.date, fa.shift_code],
    [ta.date, ta.shift_code],
  ].forEach(([d, code]) => {
    const before = coverageCell(dep, d!, code!);
    const after = coverageCell(dep, d!, code!, { list });
    if (after.state === 'below_min' && before.state !== 'below_min')
      issues.push({ code: 'COVERAGE_BELOW_MIN', message: `${fmtD(d!)} ${code}: ${after.message}`, severity: 'blocker', overridable: false, date: d, shift_code: code });
  });
  return issues.filter((i) => i.severity === 'blocker');
}

function swapView(s: SwapRequest, c?: Ctx) {
  return {
    ...s,
    from_employee: empRef(s.from_emp),
    to_employee: empRef(s.to_emp),
    department_name: depOf(s.department_id)?.name,
    validation: s.status === 'accepted' || s.status === 'requested' ? swapIssues(s) : [],
    can_decide: (() => {
      if (!c || s.status !== 'accepted' || !s.approval_id || !c.can('roster.swap.approve') || !deptVisible(c, s.department_id)) return false;
      if (s.from_emp === c.employee.id || s.to_emp === c.employee.id) return false;
      const a = col.approvals().find((x) => x.id === s.approval_id);
      return !!a && canDecide(c, a);
    })(),
  };
}

function applySwap(s: SwapRequest, c: Ctx | null) {
  const fa = rc.assignments().find((a) => a.id === s.from_assignment_id)!;
  const ta = rc.assignments().find((a) => a.id === s.to_assignment_id)!;
  fa.employee_id = s.to_emp;
  fa.source = 'swap';
  ta.employee_id = s.from_emp;
  ta.source = 'swap';
  const nmA = empById(s.from_emp)?.full_name;
  const nmB = empById(s.to_emp)?.full_name;
  const r1 = rc.rosters().find((r) => r.id === fa.roster_id);
  if (r1) logChange(c, r1, `Swap approved: ${nmA} ${fa.shift_code} ${fa.date} ↔ ${nmB} ${ta.shift_code} ${ta.date}`);
  const r2 = rc.rosters().find((r) => r.id === ta.roster_id);
  if (r2 && r2 !== r1) logChange(c, r2, `Swap approved: ${nmA} ↔ ${nmB}`);
  notify(s.from_emp, 'Your shift changed', `Swap approved — you now work ${ta.shift_code} on ${fmtD(ta.date)}.`, '/me/roster');
  notify(s.to_emp, 'Your shift changed', `Swap approved — you now work ${fa.shift_code} on ${fmtD(fa.date)}.`, '/me/roster');
}

/* ------------------------------------------------------------------ */
/* Open shifts                                                         */
/* ------------------------------------------------------------------ */
function eligibleFor(o: OpenShift, empId: string): string[] {
  const e = empById(empId);
  const dep = depOf(o.department_id);
  const why: string[] = [];
  if (!e) return ['Unknown employee'];
  if (dep && e.facility_id !== dep.facility_id) why.push('Different facility');
  if (o.eligibility.cadre && e.cadre !== o.eligibility.cadre) why.push(`Requires ${o.eligibility.cadre} cadre`);
  if (o.eligibility.designation_ids?.length && !o.eligibility.designation_ids.includes(e.designation_id)) why.push('Designation not eligible');
  const blk = blockedReason(e);
  if (blk) why.push(blk);
  return why;
}

function openShiftView(o: OpenShift, c: Ctx) {
  return {
    ...o,
    department_name: depOf(o.department_id)?.name,
    filled_employee: empRef(o.filled_by),
    i_volunteered: o.volunteers.some((v) => v.employee_id === c.employee.id),
    volunteers: o.volunteers.map((v) => {
      const issues = [...eligibleFor(o, v.employee_id), ...validateSlot({ employee_id: v.employee_id, date: o.date, shift_code: o.shift_code }, employeeSlots(v.employee_id)).filter((x) => x.severity === 'blocker').map((x) => x.message)];
      return { ...v, employee: empRef(v.employee_id), eligible: issues.length === 0, issues };
    }),
  };
}

/* ------------------------------------------------------------------ */
/* Registration                                                        */
/* ------------------------------------------------------------------ */
export function registerMock() {
  /* ---------- Shift templates ---------- */
  mock.get('/shifts', (req) => {
    const c = ctx(req);
    c.require(['shift.manage', 'roster.view', 'self.roster.view']);
    let items = rc.shifts();
    if (req.query.status) items = items.filter((s) => s.status === req.query.status);
    return [...items].sort((a, b) => a.start.localeCompare(b.start));
  });
  mock.post('/shifts', (req) => {
    const c = ctx(req);
    c.require('shift.manage');
    const b = req.body ?? {};
    validateShift(b);
    const s: Shift = {
      ...b,
      id: newId('shf'),
      status: 'active',
      version: 1,
      second_start: b.type === 'split' ? b.second_start : null,
      second_end: b.type === 'split' ? b.second_end : null,
      breaks: b.breaks ?? [],
      differentials: b.differential ? (b.differentials ?? []) : [],
      hours: 0,
      created_at: nowIso(),
      updated_at: nowIso(),
    };
    s.hours = shiftHours(s);
    rc.shifts().push(s);
    audit(c, 'shift.create', 'shift', s.id, null, s);
    return s;
  });
  mock.patch('/shifts/:id', (req) => {
    const c = ctx(req);
    c.require('shift.manage');
    const s = rc.shifts().find((x) => x.id === req.params.id);
    if (!s) notFound('Shift');
    const before = { ...s };
    const next = { ...s, ...req.body };
    if (req.body?.status && Object.keys(req.body).length === 1) {
      s.status = req.body.status;
      s.updated_at = nowIso();
      audit(c, 'shift.status', 'shift', s.id, before, s);
      return s;
    }
    validateShift(next, s.id);
    Object.assign(s, next, {
      version: s.version + 1,
      second_start: next.type === 'split' ? next.second_start : null,
      second_end: next.type === 'split' ? next.second_end : null,
      differentials: next.differential ? next.differentials ?? [] : [],
      updated_at: nowIso(),
    });
    s.hours = shiftHours(s);
    audit(c, 'shift.update', 'shift', s.id, before, s);
    return s;
  });

  /* ---------- Coverage rules ---------- */
  mock.get('/coverage-rules', (req) => {
    const c = ctx(req);
    c.require(['roster.rules.manage', 'roster.view']);
    let items = rc.coverage().filter((r) => c.can('roster.rules.manage') || deptVisible(c, r.department_id));
    if (req.query.department_id) items = items.filter((r) => r.department_id === req.query.department_id);
    return items.map((r) => ({ ...r, department_name: depOf(r.department_id)?.name }));
  });
  const validateRule = (b: Partial<CoverageRule>, id?: string) => {
    const fe: Record<string, string> = {};
    if (!b.department_id || !depOf(b.department_id)) fe.department_id = 'Department is required';
    if (!b.shift_code || !shiftByCode(b.shift_code)) fe.shift_code = 'Shift is required';
    if (!(Number(b.min_headcount) >= 0)) fe.min_headcount = 'Minimum headcount must be 0 or more';
    const skillTotal = (b.skill_mix ?? []).reduce((a, s) => a + Number(s.count || 0), 0);
    if (skillTotal > Number(b.min_headcount ?? 0)) fe.skill_mix = 'Skill mix needs more people than the minimum headcount';
    if ((b.skill_mix ?? []).some((s) => !s.label?.trim() || !(Number(s.count) > 0) || (!s.cadre && !s.designation_ids?.length))) fe.skill_mix = 'Each skill row needs a label, count and a cadre or designation';
    if (b.nurse_bed_ratio && !/^\d+:\d+$/.test(b.nurse_bed_ratio)) fe.nurse_bed_ratio = 'Use the form 1:2';
    if (b.nurse_bed_ratio && !b.beds) fe.beds = 'Beds are required with a ratio';
    if (rc.coverage().some((r) => r.id !== id && r.department_id === b.department_id && r.shift_code === b.shift_code && r.day_type === b.day_type)) fe.day_type = 'A rule already exists for this department, shift and day type';
    if (Object.keys(fe).length) badRequest('Please fix the highlighted fields.', fe);
  };
  mock.post('/coverage-rules', (req) => {
    const c = ctx(req);
    c.require('roster.rules.manage');
    validateRule(req.body);
    const r: CoverageRule = { ...req.body, id: newId('cov'), min_headcount: Number(req.body.min_headcount), beds: req.body.beds ? Number(req.body.beds) : null, created_at: nowIso(), updated_at: nowIso() };
    rc.coverage().push(r);
    audit(c, 'coverage_rule.create', 'coverage_rule', r.id, null, r);
    return r;
  });
  mock.patch('/coverage-rules/:id', (req) => {
    const c = ctx(req);
    c.require('roster.rules.manage');
    const r = rc.coverage().find((x) => x.id === req.params.id);
    if (!r) notFound('Coverage rule');
    const next = { ...r, ...req.body };
    validateRule(next, r.id);
    const before = { ...r };
    Object.assign(r, next, { min_headcount: Number(next.min_headcount), beds: next.beds ? Number(next.beds) : null, updated_at: nowIso() });
    audit(c, 'coverage_rule.update', 'coverage_rule', r.id, before, r);
    return r;
  });
  mock.delete('/coverage-rules/:id', (req) => {
    const c = ctx(req);
    c.require('roster.rules.manage');
    const r = rc.coverage().find((x) => x.id === req.params.id);
    if (!r) notFound('Coverage rule');
    db.remove('roster_coverage_rules', r.id);
    audit(c, 'coverage_rule.delete', 'coverage_rule', r.id, r, null);
    return { ok: true };
  });

  /* ---------- Fatigue rules ---------- */
  mock.get('/fatigue-rules', (req) => {
    const c = ctx(req);
    c.require(['roster.rules.manage', 'roster.view']);
    return fatigue();
  });
  mock.put('/fatigue-rules', (req) => {
    const c = ctx(req);
    c.require('roster.rules.manage');
    const b = req.body ?? {};
    const fe: Record<string, string> = {};
    if (!(b.min_rest_hours >= 6 && b.min_rest_hours <= 24)) fe.min_rest_hours = 'Between 6 and 24 hours';
    if (!(b.max_consecutive_nights >= 1 && b.max_consecutive_nights <= 14)) fe.max_consecutive_nights = 'Between 1 and 14';
    if (!(b.max_consecutive_days >= 1 && b.max_consecutive_days <= 14)) fe.max_consecutive_days = 'Between 1 and 14';
    if (!(b.weekly_hour_cap > 0)) fe.weekly_hour_cap = 'Required';
    if (!(b.legal_weekly_hour_cap >= b.weekly_hour_cap)) fe.legal_weekly_hour_cap = 'Legal maximum must be at least the policy cap';
    if (Object.keys(fe).length) badRequest('Please fix the highlighted fields.', fe);
    const f = fatigue();
    const before = { ...f };
    Object.assign(f, {
      min_rest_hours: Number(b.min_rest_hours),
      max_consecutive_nights: Number(b.max_consecutive_nights),
      max_consecutive_days: Number(b.max_consecutive_days),
      weekly_hour_cap: Number(b.weekly_hour_cap),
      legal_weekly_hour_cap: Number(b.legal_weekly_hour_cap),
      overridable: { ...f.overridable, ...(b.overridable ?? {}) },
      updated_at: nowIso(),
      updated_by: c.employee.full_name,
    });
    audit(c, 'fatigue_rules.update', 'fatigue_rules', f.id, before, f);
    return f;
  });

  /* ---------- Rotation patterns ---------- */
  mock.get('/rotation-patterns', (req) => {
    const c = ctx(req);
    c.require(['roster.rules.manage', 'roster.edit', 'roster.view']);
    let items = rc.patterns();
    if (req.query.department_id) items = items.filter((p) => !p.department_scope.length || p.department_scope.includes(req.query.department_id!));
    return items;
  });
  const validatePattern = (b: any) => {
    const fe: Record<string, string> = {};
    if (!b?.name?.trim()) fe.name = 'Name is required';
    if (!Array.isArray(b?.sequence) || b.sequence.length < 2) fe.sequence = 'Add at least two steps';
    else if (b.sequence.some((x: string) => x !== 'OFF' && !shiftByCode(x))) fe.sequence = 'Unknown shift code in sequence';
    else if (!b.sequence.includes('OFF')) fe.sequence = 'Include at least one OFF day (weekly rest)';
    if (Object.keys(fe).length) badRequest('Please fix the highlighted fields.', fe);
  };
  mock.post('/rotation-patterns', (req) => {
    const c = ctx(req);
    c.require('roster.rules.manage');
    validatePattern(req.body);
    const p = { id: newId('rot'), name: req.body.name, sequence: req.body.sequence, cycle_length: req.body.sequence.length, department_scope: req.body.department_scope ?? [], description: req.body.description, created_at: nowIso() };
    rc.patterns().push(p);
    audit(c, 'rotation_pattern.create', 'rotation_pattern', p.id, null, p);
    return p;
  });
  mock.patch('/rotation-patterns/:id', (req) => {
    const c = ctx(req);
    c.require('roster.rules.manage');
    const p = rc.patterns().find((x) => x.id === req.params.id);
    if (!p) notFound('Rotation pattern');
    const next = { ...p, ...req.body };
    validatePattern(next);
    const before = { ...p };
    Object.assign(p, next, { cycle_length: next.sequence.length });
    audit(c, 'rotation_pattern.update', 'rotation_pattern', p.id, before, p);
    return p;
  });
  mock.delete('/rotation-patterns/:id', (req) => {
    const c = ctx(req);
    c.require('roster.rules.manage');
    db.remove('roster_rotation_patterns', req.params.id!);
    audit(c, 'rotation_pattern.delete', 'rotation_pattern', req.params.id!);
    return { ok: true };
  });

  /* ---------- Self-service roster (register before /rosters/:id) ---------- */
  mock.get('/rosters/me', (req) => {
    const c = ctx(req);
    c.require('self.roster.view');
    const from = req.query.from ?? addDays(todayStr(), -7);
    const to = req.query.to ?? addDays(todayStr(), 28);
    const published = new Set(rc.rosters().filter((r) => r.status === 'published').map((r) => r.id));
    const items: MyShift[] = rc
      .assignments()
      .filter((a) => a.employee_id === c.employee.id && published.has(a.roster_id) && a.date >= from && a.date <= to)
      .map((a) => {
        const s = shiftByCode(a.shift_code);
        const r = rc.rosters().find((x) => x.id === a.roster_id)!;
        return {
          id: a.id,
          date: a.date,
          shift_code: a.shift_code,
          shift: s ? { code: s.code, name: s.name, type: s.type, start: s.start, end: s.end, second_start: s.second_start, second_end: s.second_end, crosses_midnight: s.crosses_midnight, hours: s.hours } : null,
          department_id: r.department_id,
          department_name: depOf(r.department_id)?.name,
          roster_id: r.id,
          source: a.source,
          oncall: a.oncall,
          status: a.status,
        };
      })
      .sort((a, b) => a.date.localeCompare(b.date));
    return items;
  });

  mock.get('/rosters/team', (req) => {
    const c = ctx(req);
    c.require(['self.roster.view', 'roster.view']);
    const depId = req.query.department_id && c.can('roster.view') && deptVisible(c, req.query.department_id) ? req.query.department_id : c.employee.department_id;
    const from = req.query.from ?? todayStr();
    const to = req.query.to ?? addDays(from, 13);
    const published = new Set(rc.rosters().filter((r) => r.department_id === depId && r.status === 'published').map((r) => r.id));
    const items = rc.assignments().filter((a) => published.has(a.roster_id) && a.status === 'scheduled' && a.date >= from && a.date <= to);
    return {
      department_id: depId,
      department_name: depOf(depId)?.name,
      assignments: items.map((a) => ({ id: a.id, employee_id: a.employee_id, employee: empRef(a.employee_id), date: a.date, shift_code: a.shift_code })),
    };
  });

  /* ---------- Rosters ---------- */
  mock.get('/rosters', (req) => {
    const c = ctx(req);
    c.require('roster.view');
    let items = rc.rosters().filter((r) => deptVisible(c, r.department_id));
    if (req.query.department_id) items = items.filter((r) => r.department_id === req.query.department_id);
    if (req.query.status) items = items.filter((r) => r.status === req.query.status);
    items = [...items].sort((a, b) => b.start_date.localeCompare(a.start_date) || a.department_id.localeCompare(b.department_id));
    return paginate(items.map(withRosterExtras), { page_size: '50', ...req.query });
  });

  mock.post('/rosters', (req) => {
    const c = ctx(req);
    c.require('roster.edit');
    const { department_id, period_type, start_date } = req.body ?? {};
    const fe: Record<string, string> = {};
    if (!department_id || !depOf(department_id)) fe.department_id = 'Department is required';
    if (!['week', 'month'].includes(period_type)) fe.period_type = 'Choose week or month';
    if (!start_date) fe.start_date = 'Start date is required';
    if (Object.keys(fe).length) badRequest('Please fix the highlighted fields.', fe);
    if (!canEditDept(c, department_id)) forbidden('You can only build rosters for your own department.');
    const start = period_type === 'week' ? weekStart(start_date) : dayjs(start_date).startOf('month').format('YYYY-MM-DD');
    const end = period_type === 'week' ? addDays(start, 6) : dayjs(start).endOf('month').format('YYYY-MM-DD');
    const clash = rc.rosters().find((r) => r.department_id === department_id && r.start_date <= end && r.end_date >= start);
    if (clash) conflict('ROSTER_EXISTS', `A roster for this department already covers ${clash.start_date} – ${clash.end_date}.`);
    const r: Roster = { id: newId('ros'), department_id, facility_id: depOf(department_id)!.facility_id, period_type, start_date: start, end_date: end, status: 'draft', version: 1, published_at: null, published_by: null, override_reason: null, created_at: nowIso(), updated_at: nowIso() };
    db.insert('roster_rosters', r);
    audit(c, 'roster.create', 'roster', r.id, null, r);
    return withRosterExtras(r);
  });

  mock.get('/rosters/:id', (req) => {
    const c = ctx(req);
    c.require('roster.view');
    const r = getRoster(req.params.id!);
    if (!deptVisible(c, r.department_id)) forbidden('This roster belongs to another department.');
    return rosterDetail(c, r);
  });

  mock.get('/rosters/:id/coverage', (req) => {
    const c = ctx(req);
    c.require('roster.view');
    const r = getRoster(req.params.id!);
    if (!deptVisible(c, r.department_id)) forbidden();
    return rosterCoverage(r);
  });

  mock.get('/rosters/:id/validate', (req) => {
    const c = ctx(req);
    c.require('roster.view');
    const r = getRoster(req.params.id!);
    if (!deptVisible(c, r.department_id)) forbidden();
    const v = validateRoster(r);
    return { ...v, can_override: canOverride(c, r.department_id), has_hard_blockers: v.blockers.some((b) => !b.overridable) };
  });

  mock.post('/rosters/:id/assignments', (req) => {
    const c = ctx(req);
    c.require('roster.edit');
    const r = getRoster(req.params.id!);
    if (!canEditDept(c, r.department_id)) forbidden('You can only edit rosters of your own department.');
    const b = req.body ?? {};
    if (r.status === 'published' && !b.acknowledge_published) conflict('ROSTER_LOCKED', 'This roster is published. Confirm the edit as a tracked change — affected staff will be re-notified.');
    if (!b.date || b.date < r.start_date || b.date > r.end_date) badRequest('Date is outside the roster period', { date: 'Outside period' });
    const e = empById(b.employee_id);
    if (!e || e.department_id !== r.department_id) badRequest('Employee is not in this department', { employee_id: 'Not in department' });
    const s = shiftByCode(b.shift_code);
    if (!s || s.status !== 'active') badRequest('Choose an active shift', { shift_code: 'Unknown shift' });
    const sameDay = rc.assignments().filter((a) => a.roster_id === r.id && a.employee_id === e.id && a.date === b.date && a.status === 'scheduled');
    const replaced = b.replace ? sameDay : [];
    const others = employeeSlots(e.id).filter((x) => !replaced.some((rp) => rp.id === (x as Assignment).id));
    const issues = validateSlot({ employee_id: e.id, date: b.date, shift_code: s.code }, others);
    const blockers = issues.filter((i) => i.severity === 'blocker');
    const allowOverride = canOverride(c, r.department_id);
    if (blockers.some((i) => !i.overridable)) ruleError(blockers.filter((i) => !i.overridable), false);
    if (blockers.length && !b.override_reason?.trim()) ruleError(blockers, allowOverride);
    if (blockers.length && !allowOverride) forbidden('You are not permitted to override roster rules.');
    // Coverage effect of the replaced shift
    const warnings: RuleIssue[] = issues.filter((i) => i.severity === 'warning');
    replaced.forEach((old) => {
      db.remove('roster_assignments', old.id);
      if (old.shift_code !== s.code) {
        const cell = coverageCell(r.department_id, old.date, old.shift_code);
        if (cell.state === 'below_min') warnings.push({ code: 'COVERAGE_BELOW_MIN', message: `${fmtD(old.date)} ${old.shift_code}: ${cell.message}`, severity: 'warning', overridable: true, date: old.date, shift_code: old.shift_code });
      }
    });
    const a: Assignment = {
      id: newId('asg'),
      roster_id: r.id,
      employee_id: e.id,
      date: b.date,
      shift_code: s.code,
      status: 'scheduled',
      source: 'manual',
      oncall: !!b.oncall || s.type === 'on_call',
      override_reason: blockers.length ? b.override_reason.trim() : null,
      created_at: nowIso(),
    };
    db.insert('roster_assignments', a);
    if (blockers.length) audit(c, 'roster.override', 'roster_assignment', a.id, null, { rules: blockers.map((x) => x.code), reason: a.override_reason });
    audit(c, 'roster.assign', 'roster_assignment', a.id, replaced[0] ?? null, a);
    const summary = `${e.full_name}: ${replaced[0] ? `${replaced[0].shift_code} → ` : ''}${s.code} on ${fmtD(b.date)}${blockers.length ? ` (override: ${blockers.map((x) => x.code).join(', ')})` : ''}`;
    if (r.status === 'published') {
      logChange(c, r, summary);
      notify(e.id, 'Your shift changed', `${s.name} (${s.start}–${s.second_end ?? s.end}) on ${fmtD(b.date)}`, '/me/roster');
    } else {
      r.version += 1;
      r.updated_at = nowIso();
    }
    return { assignment: a, warnings };
  });

  mock.delete('/rosters/:id/assignments/:assignmentId', (req) => {
    const c = ctx(req);
    c.require('roster.edit');
    const r = getRoster(req.params.id!);
    if (!canEditDept(c, r.department_id)) forbidden('You can only edit rosters of your own department.');
    if (r.status === 'published' && req.query.acknowledge_published !== 'true') conflict('ROSTER_LOCKED', 'This roster is published. Confirm the edit as a tracked change.');
    const a = rc.assignments().find((x) => x.id === req.params.assignmentId && x.roster_id === r.id);
    if (!a) notFound('Assignment');
    db.remove('roster_assignments', a.id);
    audit(c, 'roster.unassign', 'roster_assignment', a.id, a, null);
    const name = empById(a.employee_id)?.full_name;
    if (r.status === 'published') {
      logChange(c, r, `${name}: removed from ${a.shift_code} on ${fmtD(a.date)}`);
      notify(a.employee_id, 'Your shift changed', `You were removed from ${a.shift_code} on ${fmtD(a.date)}.`, '/me/roster');
    } else {
      r.version += 1;
      r.updated_at = nowIso();
    }
    const cell = coverageCell(r.department_id, a.date, a.shift_code);
    const warnings: RuleIssue[] =
      cell.state === 'below_min'
        ? [{ code: 'COVERAGE_BELOW_MIN', message: `${fmtD(a.date)} ${a.shift_code}: ${cell.message}`, severity: 'warning', overridable: true, date: a.date, shift_code: a.shift_code }]
        : [];
    if (warnings.length && r.status === 'published') {
      const head = depOf(r.department_id)?.head_id;
      if (head && head !== c.employee.id) notify(head, 'Coverage below minimum', warnings[0]!.message, `/roster/${r.id}`);
    }
    return { ok: true, warnings };
  });

  mock.post('/rosters/:id/generate', (req) => {
    const c = ctx(req);
    c.require('roster.edit');
    const r = getRoster(req.params.id!);
    if (!canEditDept(c, r.department_id)) forbidden();
    if (r.status === 'published') conflict('ROSTER_LOCKED', 'Published rosters cannot be regenerated. Edit individual shifts as tracked changes instead.');
    const mode = req.body?.mode === 'rotation' ? 'rotation' : 'auto';
    const job = generateProposal(r, mode, req.body?.pattern_id, req.body?.keep_existing !== false);
    rc.jobs().unshift(job);
    audit(c, 'roster.generate', 'roster', r.id, null, { job: job.id, mode, added: job.diff.added.length, unmet: job.unmet.length });
    return job;
  });

  mock.post('/rosters/:id/generate/:jobId/commit', (req) => {
    const c = ctx(req);
    c.require('roster.edit');
    const r = getRoster(req.params.id!);
    if (!canEditDept(c, r.department_id)) forbidden();
    const job = rc.jobs().find((j) => j.id === req.params.jobId && j.roster_id === r.id);
    if (!job) notFound('Proposal');
    if (job.status !== 'completed') conflict('ALREADY_COMMITTED', 'This proposal has already been applied or discarded.');
    if (job.base_version !== r.version) conflict('VERSION_CONFLICT', 'The roster changed after this proposal was generated. Reload and generate again.');
    const keep = new Set(job.proposed.map((p) => `${p.employee_id}|${p.date}|${p.shift_code}`));
    const current = rc.assignments().filter((a) => a.roster_id === r.id && a.status === 'scheduled');
    current.filter((a) => !keep.has(`${a.employee_id}|${a.date}|${a.shift_code}`)).forEach((a) => db.remove('roster_assignments', a.id));
    const have = new Set(rc.assignments().filter((a) => a.roster_id === r.id && a.status === 'scheduled').map((a) => `${a.employee_id}|${a.date}|${a.shift_code}`));
    job.proposed
      .filter((p) => !have.has(`${p.employee_id}|${p.date}|${p.shift_code}`))
      .forEach((p) =>
        db.insert<Assignment>('roster_assignments', { id: newId('asg'), roster_id: r.id, employee_id: p.employee_id, date: p.date, shift_code: p.shift_code, status: 'scheduled', source: 'auto', oncall: shiftByCode(p.shift_code)?.type === 'on_call', created_at: nowIso() }),
      );
    job.status = 'committed';
    logChange(c, r, `${job.mode === 'rotation' ? 'Rotation' : 'Auto-schedule'} applied: +${job.diff.added.length} / −${job.diff.removed.length} / ~${job.diff.changed.length}`);
    audit(c, 'roster.generate.commit', 'roster', r.id, null, { job: job.id });
    return rosterDetail(c, r);
  });

  mock.post('/rosters/:id/generate/:jobId/discard', (req) => {
    const c = ctx(req);
    c.require('roster.edit');
    const job = rc.jobs().find((j) => j.id === req.params.jobId);
    if (job && job.status === 'completed') job.status = 'discarded';
    return { ok: true };
  });

  mock.post('/rosters/:id/publish', (req) => {
    const c = ctx(req);
    c.require('roster.publish');
    const r = getRoster(req.params.id!);
    if (!deptVisible(c, r.department_id)) forbidden('You can only publish rosters of your own department.');
    if (req.body?.version !== undefined && Number(req.body.version) !== r.version) conflict('VERSION_CONFLICT', 'Someone else changed this roster. Reload to see the latest version before publishing.');
    const { blockers } = validateRoster(r);
    const hard = blockers.filter((b) => !b.overridable);
    if (hard.length) throw new MockError(409, hard[0]!.code, `Cannot publish — ${hard.length} non-overridable issue(s): ${hard.map((h) => h.message).join(' · ')}`);
    const reason = String(req.body?.override_reason ?? '').trim();
    if (blockers.length && !reason) throw new MockError(409, blockers[0]!.code, `Cannot publish — ${blockers.length} blocker(s). Fix them or publish with an override reason.`, { override: 'allowed' });
    if (blockers.length && reason.length < 5) badRequest('Override reason must be at least 5 characters', { override_reason: 'Too short' });
    const before = { ...r };
    const wasPublished = r.status === 'published';
    r.status = 'published';
    r.published_at = nowIso();
    r.published_by = c.employee.id;
    if (blockers.length) r.override_reason = reason;
    logChange(c, r, `${wasPublished ? 'Re-published' : 'Published'}${blockers.length ? ` with override (${blockers.length} blocker(s)): ${reason}` : ''}`);
    if (blockers.length) audit(c, 'roster.publish.override', 'roster', r.id, null, { blockers: blockers.map((b) => b.message), reason });
    audit(c, 'roster.publish', 'roster', r.id, before, r);
    const dep = depOf(r.department_id);
    const people = new Set(rc.assignments().filter((a) => a.roster_id === r.id && a.status === 'scheduled').map((a) => a.employee_id));
    people.forEach((id) => notify(id, wasPublished ? 'Roster updated' : 'Roster published', `${dep?.name} roster for ${dayjs(r.start_date).format('DD MMM')} – ${dayjs(r.end_date).format('DD MMM')} is ${wasPublished ? 'updated' : 'now live'}.`, '/me/roster'));
    return withRosterExtras(r);
  });

  /* ---------- Swaps ---------- */
  mock.get('/swaps', (req) => {
    const c = ctx(req);
    let items = rc.swaps();
    if (req.query.view === 'manage') {
      c.require(['roster.swap.approve', 'roster.view']);
      items = items.filter((s) => deptVisible(c, s.department_id));
    } else {
      c.require('self.roster.view');
      items = items.filter((s) => s.from_emp === c.employee.id || s.to_emp === c.employee.id);
    }
    if (req.query.status) items = items.filter((s) => (req.query.status === 'open' ? ['requested', 'accepted'].includes(s.status) : s.status === req.query.status));
    return [...items].sort((a, b) => b.created_at.localeCompare(a.created_at)).map((s) => swapView(s, c));
  });

  mock.post('/swaps', (req) => {
    const c = ctx(req);
    c.require('self.swap.request');
    const { from_assignment_id, to_assignment_id, reason } = req.body ?? {};
    const fa = rc.assignments().find((a) => a.id === from_assignment_id);
    const ta = rc.assignments().find((a) => a.id === to_assignment_id);
    if (!fa || fa.employee_id !== c.employee.id || fa.status !== 'scheduled') badRequest('Choose one of your scheduled shifts', { from_assignment_id: 'Invalid' });
    if (!ta || ta.status !== 'scheduled' || ta.employee_id === c.employee.id) badRequest("Choose a colleague's shift", { to_assignment_id: 'Invalid' });
    if (fa.date < todayStr() || ta.date < todayStr()) badRequest('Past shifts cannot be swapped');
    const fr = rc.rosters().find((r) => r.id === fa.roster_id)!;
    const tr = rc.rosters().find((r) => r.id === ta.roster_id)!;
    if (fr.status !== 'published' || tr.status !== 'published') badRequest('Only published shifts can be swapped');
    if (fr.department_id !== tr.department_id) badRequest('Swaps are limited to colleagues in the same department');
    if (rc.swaps().some((s) => ['requested', 'accepted'].includes(s.status) && [s.from_assignment_id, s.to_assignment_id].some((x) => x === fa.id || x === ta.id)))
      conflict('SWAP_EXISTS', 'One of these shifts already has an open swap request.');
    const s: SwapRequest = {
      id: newId('swp'),
      from_emp: c.employee.id,
      to_emp: ta.employee_id,
      from_assignment_id: fa.id,
      to_assignment_id: ta.id,
      from_date: fa.date,
      from_shift: fa.shift_code,
      to_date: ta.date,
      to_shift: ta.shift_code,
      department_id: fr.department_id,
      reason,
      status: 'requested',
      approval_id: null,
      history: [{ at: nowIso(), actor: c.employee.full_name, action: 'requested', note: reason }],
      created_at: nowIso(),
    };
    const issues = swapIssues(s);
    if (issues.length) ruleError(issues, false);
    db.insert('roster_swaps', s);
    notify(s.to_emp, 'Swap request to review', `${c.employee.full_name} asks to swap ${s.from_shift} ${fmtD(s.from_date)} ↔ your ${s.to_shift} ${fmtD(s.to_date)}`, '/me/roster');
    audit(c, 'swap.request', 'shift_swap', s.id, null, s);
    return swapView(s, c);
  });

  const getSwap = (id: string) => {
    const s = rc.swaps().find((x) => x.id === id);
    if (!s) notFound('Swap request');
    return s;
  };

  mock.post('/swaps/:id/accept', (req) => {
    const c = ctx(req);
    const s = getSwap(req.params.id!);
    if (s.to_emp !== c.employee.id) forbidden('Only the colleague asked can accept this swap.');
    if (s.status !== 'requested') conflict('INVALID_STATE', 'This swap is no longer awaiting your response.');
    const issues = swapIssues(s);
    if (issues.length) ruleError(issues, false);
    s.status = 'accepted';
    s.history.push({ at: nowIso(), actor: c.employee.full_name, action: 'accepted' });
    const approver = approverFor(s.from_emp);
    const a = createApproval({
      entity_type: 'shift_swap',
      entity_id: s.id,
      module: 'roster',
      title: `Shift swap — ${empById(s.from_emp)?.full_name} ↔ ${empById(s.to_emp)?.full_name}`,
      summary: `${s.from_shift} ${fmtD(s.from_date)} ↔ ${s.to_shift} ${fmtD(s.to_date)}`,
      link: '/roster/swaps',
      requester_id: s.from_emp,
      approver_id: approver && approver !== s.to_emp ? approver : null,
      approver_role: approver && approver !== s.to_emp ? null : 'hr_manager',
      meta: { from_date: s.from_date, to_date: s.to_date },
    });
    s.approval_id = a.id;
    notify(s.from_emp, 'Swap accepted', `${c.employee.full_name} accepted — awaiting manager approval.`, '/me/roster');
    audit(c, 'swap.accept', 'shift_swap', s.id);
    return swapView(s, c);
  });

  mock.post('/swaps/:id/decline', (req) => {
    const c = ctx(req);
    const s = getSwap(req.params.id!);
    if (s.to_emp !== c.employee.id) forbidden();
    if (s.status !== 'requested') conflict('INVALID_STATE', 'This swap is no longer awaiting your response.');
    s.status = 'declined';
    s.decision_comment = req.body?.reason ?? null;
    s.history.push({ at: nowIso(), actor: c.employee.full_name, action: 'declined', note: req.body?.reason });
    notify(s.from_emp, 'Swap declined', `${c.employee.full_name} declined your swap request.`, '/me/roster');
    audit(c, 'swap.decline', 'shift_swap', s.id);
    return swapView(s, c);
  });

  mock.post('/swaps/:id/cancel', (req) => {
    const c = ctx(req);
    const s = getSwap(req.params.id!);
    if (s.from_emp !== c.employee.id) forbidden();
    if (!['requested', 'accepted'].includes(s.status)) conflict('INVALID_STATE', 'Only open swaps can be withdrawn.');
    s.status = 'cancelled';
    s.history.push({ at: nowIso(), actor: c.employee.full_name, action: 'withdrawn' });
    cancelApprovalsFor('shift_swap', s.id);
    audit(c, 'swap.cancel', 'shift_swap', s.id);
    return swapView(s, c);
  });

  mock.post('/swaps/:id/approve', (req) => {
    const c = ctx(req);
    c.require('roster.swap.approve');
    const s = getSwap(req.params.id!);
    if (!deptVisible(c, s.department_id)) forbidden();
    if (s.from_emp === c.employee.id || s.to_emp === c.employee.id) throw new MockError(403, 'SELF_APPROVAL_FORBIDDEN', 'You cannot approve a swap you are part of.');
    if (s.status !== 'accepted' || !s.approval_id) conflict('INVALID_STATE', 'The colleague has not accepted this swap yet.');
    const issues = swapIssues(s);
    if (issues.length) ruleError(issues, false);
    decideApproval(c, s.approval_id, 'approved', req.body?.comment);
    return swapView(s, c);
  });

  mock.post('/swaps/:id/reject', (req) => {
    const c = ctx(req);
    c.require('roster.swap.approve');
    const s = getSwap(req.params.id!);
    if (!deptVisible(c, s.department_id)) forbidden();
    const reason = String(req.body?.reason ?? '').trim();
    if (reason.length < 3) badRequest('A reason is required to reject', { reason: 'Required' });
    if (s.status === 'requested') {
      s.status = 'rejected';
      s.decision_comment = reason;
      s.history.push({ at: nowIso(), actor: c.employee.full_name, action: 'rejected', note: reason });
      notify(s.from_emp, 'Swap rejected', reason, '/me/roster');
      return swapView(s, c);
    }
    if (s.status !== 'accepted' || !s.approval_id) conflict('INVALID_STATE', 'This swap is not awaiting approval.');
    decideApproval(c, s.approval_id, 'rejected', reason);
    return swapView(s, c);
  });

  onApprovalDecision('shift_swap', (a: Approval, decision, comment, c) => {
    const s = rc.swaps().find((x) => x.id === a.entity_id);
    if (!s) return;
    if (decision === 'rejected') {
      s.status = 'rejected';
      s.decision_comment = comment ?? null;
      s.history.push({ at: nowIso(), actor: c.employee.full_name, action: 'rejected', note: comment });
      audit(c, 'swap.reject', 'shift_swap', s.id);
      return;
    }
    const issues = swapIssues(s);
    if (issues.length) {
      // Re-validation failed at approval time (e.g. decided from the shared inbox) — not applied.
      a.status = 'rejected';
      a.decision_comment = `Auto-rejected on re-validation: ${issues.map((i) => i.message).join(' · ')}`;
      s.status = 'rejected';
      s.decision_comment = a.decision_comment;
      s.history.push({ at: nowIso(), actor: 'System', action: 'rejected', note: a.decision_comment });
      notify(s.to_emp, 'Swap rejected', a.decision_comment, '/me/roster');
      return;
    }
    s.status = 'approved';
    s.decision_comment = comment ?? null;
    s.history.push({ at: nowIso(), actor: c.employee.full_name, action: 'approved', note: comment });
    applySwap(s, c);
    audit(c, 'swap.approve', 'shift_swap', s.id);
  });

  /* ---------- Open shifts ---------- */
  mock.get('/open-shifts', (req) => {
    const c = ctx(req);
    let items = rc.openShifts();
    if (req.query.view === 'manage') {
      c.require(['roster.openshift.manage', 'roster.view']);
      items = items.filter((o) => deptVisible(c, o.department_id));
    } else {
      c.require(['self.openshift.volunteer', 'self.roster.view']);
      items = items.filter((o) => o.volunteers.some((v) => v.employee_id === c.employee.id) || o.filled_by === c.employee.id || (o.status === 'open' && o.date >= todayStr() && eligibleFor(o, c.employee.id).length === 0));
    }
    if (req.query.status) items = items.filter((o) => o.status === req.query.status);
    return [...items].sort((a, b) => a.date.localeCompare(b.date)).map((o) => openShiftView(o, c));
  });

  mock.post('/open-shifts', (req) => {
    const c = ctx(req);
    c.require('roster.openshift.manage');
    const { roster_id, date, shift_code, eligibility, note } = req.body ?? {};
    const r = getRoster(roster_id);
    if (!deptVisible(c, r.department_id)) forbidden('You can only publish open shifts for your own department.');
    if (!date || date < r.start_date || date > r.end_date) badRequest('Date must fall inside the roster period', { date: 'Outside roster period' });
    if (date < todayStr()) badRequest('Date is in the past', { date: 'Past date' });
    if (!shiftByCode(shift_code)) badRequest('Choose a shift', { shift_code: 'Required' });
    const o: OpenShift = { id: newId('ops'), roster_id: r.id, department_id: r.department_id, date, shift_code, eligibility: eligibility ?? {}, note, status: 'open', volunteers: [], filled_by: null, created_by: c.employee.id, created_at: nowIso() };
    db.insert('roster_open_shifts', o);
    departmentStaff(r.department_id)
      .filter((e) => e.id !== c.employee.id && eligibleFor(o, e.id).length === 0)
      .forEach((e) => notify(e.id, 'Open shift available', `${shiftByCode(shift_code)?.name} on ${fmtD(date)} — volunteer in My Roster`, '/me/roster'));
    audit(c, 'openshift.publish', 'open_shift', o.id, null, o);
    return openShiftView(o, c);
  });

  const getOpen = (id: string) => {
    const o = rc.openShifts().find((x) => x.id === id);
    if (!o) notFound('Open shift');
    return o;
  };

  mock.post('/open-shifts/:id/volunteer', (req) => {
    const c = ctx(req);
    c.require('self.openshift.volunteer');
    const o = getOpen(req.params.id!);
    if (o.status !== 'open') conflict('INVALID_STATE', 'This open shift is no longer available.');
    if (o.volunteers.some((v) => v.employee_id === c.employee.id)) conflict('ALREADY_VOLUNTEERED', 'You have already volunteered for this shift.');
    const why = eligibleFor(o, c.employee.id);
    if (why.length) throw new MockError(422, why.some((w) => w.includes('rostered')) ? 'BLOCKED' : 'NOT_ELIGIBLE', `You are not eligible: ${why.join(', ')}`);
    const issues = validateSlot({ employee_id: c.employee.id, date: o.date, shift_code: o.shift_code }, employeeSlots(c.employee.id)).filter((x) => x.severity === 'blocker');
    if (issues.length) ruleError(issues, false);
    o.volunteers.push({ employee_id: c.employee.id, at: nowIso() });
    notify(o.created_by, 'Open shift volunteer', `${c.employee.full_name} volunteered for ${o.shift_code} on ${fmtD(o.date)}`, '/roster/open-shifts');
    audit(c, 'openshift.volunteer', 'open_shift', o.id);
    return openShiftView(o, c);
  });

  mock.post('/open-shifts/:id/withdraw', (req) => {
    const c = ctx(req);
    const o = getOpen(req.params.id!);
    if (o.status !== 'open') conflict('INVALID_STATE', 'This open shift is closed.');
    o.volunteers = o.volunteers.filter((v) => v.employee_id !== c.employee.id);
    return openShiftView(o, c);
  });

  mock.post('/open-shifts/:id/confirm', (req) => {
    const c = ctx(req);
    c.require('roster.openshift.manage');
    const o = getOpen(req.params.id!);
    if (!deptVisible(c, o.department_id)) forbidden();
    if (o.status !== 'open' && o.status !== 'escalated') conflict('INVALID_STATE', 'This open shift is already closed.');
    const empId = req.body?.employee_id;
    if (!o.volunteers.some((v) => v.employee_id === empId)) badRequest('Choose one of the volunteers', { employee_id: 'Not a volunteer' });
    if (empId === c.employee.id) throw new MockError(403, 'SELF_APPROVAL_FORBIDDEN', 'You cannot confirm yourself for an open shift.');
    const why = eligibleFor(o, empId);
    if (why.length) throw new MockError(422, 'NOT_ELIGIBLE', why.join(', '));
    const issues = validateSlot({ employee_id: empId, date: o.date, shift_code: o.shift_code }, employeeSlots(empId)).filter((x) => x.severity === 'blocker');
    if (issues.length) ruleError(issues, false);
    const r = getRoster(o.roster_id);
    const a: Assignment = { id: newId('asg'), roster_id: r.id, employee_id: empId, date: o.date, shift_code: o.shift_code, status: 'scheduled', source: 'open_shift', oncall: false, created_at: nowIso() };
    db.insert('roster_assignments', a);
    o.status = 'filled';
    o.filled_by = empId;
    logChange(c, r, `Open shift ${o.shift_code} ${fmtD(o.date)} filled by ${empById(empId)?.full_name}`);
    notify(empId, 'Open shift confirmed', `You are rostered for ${o.shift_code} on ${fmtD(o.date)}.`, '/me/roster');
    o.volunteers.filter((v) => v.employee_id !== empId).forEach((v) => notify(v.employee_id, 'Open shift filled', `${o.shift_code} on ${fmtD(o.date)} has been taken. Thank you for volunteering.`, '/me/roster'));
    audit(c, 'openshift.fill', 'open_shift', o.id, null, { filled_by: empId });
    return openShiftView(o, c);
  });

  mock.post('/open-shifts/:id/escalate', (req) => {
    const c = ctx(req);
    c.require('roster.openshift.manage');
    const o = getOpen(req.params.id!);
    if (o.status !== 'open') conflict('INVALID_STATE', 'Only open shifts can be escalated.');
    o.status = 'escalated';
    const head = depOf(o.department_id)?.head_id;
    if (head) notify(head, 'Open shift escalated', `${o.shift_code} on ${fmtD(o.date)} has no eligible volunteer — manual assignment needed.`, '/roster/open-shifts');
    audit(c, 'openshift.escalate', 'open_shift', o.id);
    return openShiftView(o, c);
  });

  mock.post('/open-shifts/:id/cancel', (req) => {
    const c = ctx(req);
    c.require('roster.openshift.manage');
    const o = getOpen(req.params.id!);
    if (o.status === 'filled') conflict('INVALID_STATE', 'Filled shifts cannot be cancelled here — edit the roster instead.');
    o.status = 'cancelled';
    audit(c, 'openshift.cancel', 'open_shift', o.id);
    return openShiftView(o, c);
  });

  /* ---------- On-call (spec: /oncall) ---------- */
  const onCallView = (o: OnCallSchedule) => ({ ...o, employee: empRef(o.employee_id), department_name: depOf(o.department_id)?.name });
  const listOnCall = (req: Parameters<Parameters<typeof mock.get>[1]>[0]) => {
    const c = ctx(req);
    let items = rc.onCall();
    if (req.query.view === 'manage') {
      c.require('roster.view');
      items = items.filter((o) => deptVisible(c, o.department_id));
    } else {
      c.require('self.roster.view');
      items = items.filter((o) => o.employee_id === c.employee.id);
    }
    if (req.query.department_id) items = items.filter((o) => o.department_id === req.query.department_id);
    if (req.query.from) items = items.filter((o) => o.end >= dayjs(req.query.from).startOf('day').toISOString());
    if (req.query.to) items = items.filter((o) => o.start <= dayjs(req.query.to).endOf('day').toISOString());
    if (req.query.status) items = items.filter((o) => o.status === req.query.status);
    return [...items].sort((a, b) => a.start.localeCompare(b.start)).map(onCallView);
  };
  const createOnCall = (req: Parameters<Parameters<typeof mock.post>[1]>[0]) => {
    const c = ctx(req);
    c.require('roster.edit');
    const { department_id, employee_id, start, end, note } = req.body ?? {};
    if (!department_id || !canEditDept(c, department_id)) forbidden('You can only schedule on-call for your own department.');
    const e = empById(employee_id);
    const fe: Record<string, string> = {};
    if (!e || e.department_id !== department_id) fe.employee_id = 'Choose a staff member of this department';
    if (!start || !end || !(end > start)) fe.end = 'End must be after start';
    if (Object.keys(fe).length) badRequest('Please fix the highlighted fields.', fe);
    const blk = blockedReason(e);
    if (blk) throw new MockError(422, 'BLOCKED', `${e!.full_name} cannot be scheduled: ${blk}`);
    if (rc.onCall().some((o) => o.employee_id === employee_id && o.status !== 'cancelled' && o.start < end && start < o.end)) conflict('DOUBLE_BOOKED', `${e!.full_name} already has an on-call window overlapping this period.`);
    // Leave clash
    const days = datesBetween(dayjs(start).tz('Asia/Kolkata').format('YYYY-MM-DD'), dayjs(end).tz('Asia/Kolkata').format('YYYY-MM-DD'));
    if (approvedLeaveDates(employee_id, days[0]!, days[days.length - 1]!).size) throw new MockError(422, 'ON_LEAVE', `${e!.full_name} is on approved leave during this window.`);
    const o: OnCallSchedule = { id: newId('onc'), department_id, employee_id, start, end, status: 'scheduled', note, created_at: nowIso() };
    db.insert('roster_oncall', o);
    notify(employee_id, 'On-call duty assigned', `${dayjs(start).tz('Asia/Kolkata').format('ddd DD MMM, HH:mm')} → ${dayjs(end).tz('Asia/Kolkata').format('ddd DD MMM, HH:mm')}`, '/me/roster');
    audit(c, 'oncall.schedule', 'oncall', o.id, null, o);
    return onCallView(o);
  };
  const patchOnCall = (req: Parameters<Parameters<typeof mock.patch>[1]>[0]) => {
    const c = ctx(req);
    c.require('roster.edit');
    const o = rc.onCall().find((x) => x.id === req.params.id);
    if (!o) notFound('On-call window');
    if (!canEditDept(c, o.department_id)) forbidden();
    const status = req.body?.status as OnCallSchedule['status'];
    if (!['called_in', 'completed', 'cancelled', 'scheduled'].includes(status)) badRequest('Invalid status');
    if (o.status === 'cancelled') conflict('INVALID_STATE', 'This on-call window was cancelled.');
    const before = { ...o };
    o.status = status;
    if (req.body?.note) o.note = req.body.note;
    audit(c, `oncall.${status}`, 'oncall', o.id, before, o);
    if (status === 'cancelled') notify(o.employee_id, 'On-call cancelled', `Your on-call from ${dayjs(o.start).tz('Asia/Kolkata').format('DD MMM HH:mm')} was cancelled.`, '/me/roster');
    return onCallView(o);
  };
  mock.get('/on-call', listOnCall);
  mock.post('/on-call', createOnCall);
  mock.patch('/on-call/:id', patchOnCall);
}
