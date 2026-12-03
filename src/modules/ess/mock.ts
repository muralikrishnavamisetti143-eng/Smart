/**
 * Mock API for module: ess (Employee Self-Service).
 * Owned endpoints: /app/* (BFF), /separations, /clearance-tasks, /assistance-requests, /tickets,
 * /employee-cases, /announcements, /directory, /birthdays, /employees/me/birthday-preference,
 * /me/devices, /me/notification-preferences.
 * /approvals/* and /notifications/* live in src/lib/mock/handlers/core.ts (not redefined here).
 */
import { mock, paginate, textMatch, notFound, badRequest, conflict, forbidden, MockError, type MockRequest } from '@/lib/mock/adapter';
import { db, newId, nowIso } from '@/lib/mock/db';
import {
  col,
  ctx,
  inScope,
  empById,
  empRef,
  audit,
  notify,
  notifyRole,
  createApproval,
  onApprovalDecision,
  cancelApprovalsFor,
  approverFor,
  canDecide,
  setEmployeeLifecycle,
  type Ctx,
  type Emp,
} from '@/lib/mock/shared';
import { dayjs } from '@/lib/utils';
import { env } from '@/config/env';

/* ================================================================== */
/* Helpers                                                            */
/* ================================================================== */

const today = () => dayjs().format('YYYY-MM-DD');
const daysFromNow = (d: number) => dayjs().add(d, 'day').format('YYYY-MM-DD');
const hoursAgo = (h: number) => new Date(Date.now() - h * 3600_000).toISOString();
const isHrRole = (c: Ctx) => c.role === 'hr_manager' || c.role === 'hr_executive';
const isSeniorReviewer = (c: Ctx) => c.role === 'hr_manager' || c.role === 'super_admin';
const nameOf = (id?: string | null) => empById(id)?.full_name ?? 'Unknown';
const deptName = (id?: string | null) => col.departments().find((d: any) => d.id === id)?.name ?? null;
const desigName = (id?: string | null) => col.designations().find((d: any) => d.id === id)?.name ?? null;
const facName = (id?: string | null) => col.facilities().find((f: any) => f.id === id)?.name ?? null;

function seq(collection: { length: number }, prefix: string, base: number) {
  return `${prefix}-${dayjs().format('YYYY')}-${String(base + collection.length + 1).padStart(4, '0')}`;
}

function requireText(v: unknown, field: string, min: number, label: string) {
  const s = String(v ?? '').trim();
  if (s.length < min) badRequest(`${label} must be at least ${min} characters.`, { [field]: `At least ${min} characters` });
  return s;
}

function validateAttachment(a: any) {
  if (!a) return null;
  const name = String(a.name ?? '');
  const ext = '.' + (name.split('.').pop() ?? '').toLowerCase();
  if (!env.allowedUploadTypes.includes(ext)) badRequest(`File type ${ext} is not allowed.`, { attachment: 'Unsupported file type' });
  if (Number(a.size ?? 0) > env.maxUploadMb * 1024 * 1024) badRequest(`File is larger than ${env.maxUploadMb} MB.`, { attachment: 'File too large' });
  return { name, size: Number(a.size ?? 0) };
}

/* ================================================================== */
/* Service desk / ticket engine (§31.3 + §31.8 share one engine)      */
/* ================================================================== */

type Team = 'IT' | 'HR';
type TStatus = 'open' | 'assigned' | 'in_progress' | 'awaiting_info' | 'resolved' | 'closed';

interface TicketEventDoc {
  id: string;
  event_type: 'created' | 'assigned' | 'status_changed' | 'comment' | 'info_requested' | 'reopened' | 'team_changed';
  old_value?: string | null;
  new_value?: string | null;
  actor_id: string;
  actor_name: string;
  comment?: string;
  file_ref?: string | null;
  visibility: 'public' | 'internal';
  timestamp: string;
}

interface TicketDoc {
  id: string;
  ticket_no: string;
  requester_id: string;
  category: Team;
  subcategory: string;
  subject: string;
  description: string;
  priority: 'low' | 'medium' | 'high' | 'urgent';
  status: TStatus;
  assigned_team: Team;
  assigned_to: string | null;
  hr_private: boolean;
  attachment?: { name: string; size: number } | null;
  due_at: string;
  created_at: string;
  updated_at: string;
  resolved_at?: string | null;
  closed_at?: string | null;
  events: TicketEventDoc[];
}

const SLA_HOURS = { urgent: 4, high: 8, medium: 24, low: 72 } as const;
const PRIORITY_RANK = { urgent: 0, high: 1, medium: 2, low: 3 } as const;

const SUBCATEGORIES: Record<Team, string[]> = {
  IT: ['Hardware', 'Software / HIS', 'Network & Wi-Fi', 'Email & Accounts', 'Access request', 'Printer', 'Kiosk / ID card', 'Other'],
  HR: ['Payroll query', 'Leave & attendance', 'Letters & certificates', 'Policy clarification', 'Benefits & insurance', 'Personal / confidential', 'Other'],
};

function ev(
  actor: string,
  event_type: TicketEventDoc['event_type'],
  at: string,
  extra: Partial<TicketEventDoc> = {},
): TicketEventDoc {
  return { id: newId('tev'), event_type, actor_id: actor, actor_name: nameOf(actor), visibility: 'public', timestamp: at, ...extra };
}

function seedTickets(): TicketDoc[] {
  const mk = (
    n: number,
    requester: string,
    category: Team,
    subcategory: string,
    subject: string,
    description: string,
    priority: TicketDoc['priority'],
    status: TStatus,
    ageH: number,
    assignee: string | null,
    extraEvents: (created: string) => TicketEventDoc[] = () => [],
    hr_private = false,
  ): TicketDoc => {
    const created = hoursAgo(ageH);
    const events = [ev(requester, 'created', created, { new_value: 'open' })];
    if (assignee) events.push(ev(category === 'IT' ? 'emp_007' : 'emp_001', 'assigned', hoursAgo(ageH - 0.5), { new_value: nameOf(assignee) }));
    events.push(...extraEvents(created));
    const last = events[events.length - 1]!.timestamp;
    return {
      id: `tkt_${n}`,
      ticket_no: `HD-2026-${String(100 + n).padStart(4, '0')}`,
      requester_id: requester,
      category,
      subcategory,
      subject,
      description,
      priority,
      status,
      assigned_team: category,
      assigned_to: assignee,
      hr_private,
      attachment: null,
      due_at: new Date(new Date(created).getTime() + SLA_HOURS[priority] * 3600_000).toISOString(),
      created_at: created,
      updated_at: last,
      resolved_at: status === 'resolved' || status === 'closed' ? last : null,
      closed_at: status === 'closed' ? last : null,
      events,
    };
  };
  return [
    mk(1, 'emp_017', 'IT', 'Printer', 'Ward 3 nursing station printer keeps jamming', 'The label printer at the Ward 3 nursing station jams every few prints. We need it for specimen labels during the morning round.', 'medium', 'open', 3, null),
    mk(2, 'emp_021', 'IT', 'Access request', 'HIS access for NICU medication module', 'I have been moved to medication rounds in NICU and need access to the HIS medication administration module.', 'high', 'assigned', 6, 'emp_007'),
    mk(3, 'emp_012', 'IT', 'Software / HIS', 'PACS viewer very slow in Radiology reading room', 'Loading CT studies takes over 2 minutes on reading room workstation RR-2. Other workstations are fine.', 'high', 'in_progress', 20, 'emp_007', () => [
      ev('emp_007', 'status_changed', hoursAgo(18), { old_value: 'assigned', new_value: 'in_progress' }),
      ev('emp_007', 'comment', hoursAgo(17.5), { comment: 'Checked RR-2 — the local cache disk is almost full. Scheduling a cleanup tonight after 10 PM.' }),
      ev('emp_007', 'comment', hoursAgo(17), { comment: 'Vendor ticket raised for cache policy change (ref PACS-88231).', visibility: 'internal' }),
    ]),
    mk(4, 'emp_008', 'HR', 'Payroll query', 'Night shift allowance missing in November payslip', 'I worked 6 night shifts in November but my payslip does not show the night shift allowance.', 'medium', 'awaiting_info', 30, 'emp_010', () => [
      ev('emp_010', 'status_changed', hoursAgo(28), { old_value: 'assigned', new_value: 'in_progress' }),
      ev('emp_010', 'info_requested', hoursAgo(26), { old_value: 'in_progress', new_value: 'awaiting_info', comment: 'Could you share the dates of the night shifts? The roster shows 4 nights — 2 may have been swapped.' }),
    ]),
    mk(5, 'emp_008', 'HR', 'Letters & certificates', 'Experience letter for nursing council renewal', 'Please issue an experience letter covering my ICU tenure for the nursing council registration renewal.', 'low', 'resolved', 96, 'emp_010', () => [
      ev('emp_010', 'status_changed', hoursAgo(90), { old_value: 'assigned', new_value: 'in_progress' }),
      ev('emp_010', 'status_changed', hoursAgo(50), { old_value: 'in_progress', new_value: 'resolved', comment: 'Experience letter signed and uploaded to My Documents.' }),
    ]),
    mk(6, 'emp_014', 'IT', 'Email & Accounts', 'Cannot log in to staff email', 'My staff email password expired and the reset link is not arriving.', 'medium', 'closed', 200, 'emp_007', () => [
      ev('emp_007', 'status_changed', hoursAgo(198), { old_value: 'assigned', new_value: 'resolved', comment: 'Password reset done at the IT desk; reset SMS gateway issue fixed.' }),
      ev('emp_014', 'status_changed', hoursAgo(180), { old_value: 'resolved', new_value: 'closed', comment: 'Working now, thanks.' }),
    ]),
    mk(7, 'emp_011', 'HR', 'Personal / confidential', 'Request for confidential discussion about a personal matter', 'I would like to discuss a personal family situation that may affect my shift availability. Please keep this confidential.', 'medium', 'open', 5, null, () => [], true),
    mk(8, 'emp_014', 'IT', 'Kiosk / ID card', 'ID card not recognised at Block A kiosk', 'My staff ID card is not accepted at the Block A kiosk since Monday. The PIN option works.', 'high', 'in_progress', 10, 'emp_007', () => [
      ev('emp_007', 'status_changed', hoursAgo(9), { old_value: 'assigned', new_value: 'in_progress', comment: 'Card re-encoding scheduled — please visit the IT desk (ground floor) any time today.' }),
    ]),
    mk(9, 'emp_003', 'IT', 'Hardware', 'ER cubicle 4 workstation not booting', 'Workstation in ER cubicle 4 shows a blank screen after power on. Need it urgently for triage notes.', 'urgent', 'resolved', 26, 'emp_007', () => [
      ev('emp_007', 'status_changed', hoursAgo(25), { old_value: 'assigned', new_value: 'in_progress' }),
      ev('emp_007', 'status_changed', hoursAgo(23), { old_value: 'in_progress', new_value: 'resolved', comment: 'Faulty RAM module replaced.' }),
    ]),
  ];
}

const tickets = () => db.collection<TicketDoc>('ess_tickets', seedTickets);

function agentTeams(c: Ctx): Team[] {
  if (!c.can('helpdesk.agent')) return [];
  if (c.role === 'super_admin') return ['IT', 'HR'];
  const t: Team[] = [];
  if (c.employee.department_id === 'dep_it') t.push('IT');
  if (isHrRole(c)) t.push('HR');
  return t;
}

/** HR-private items are visible only to HR-role agents — never to IT (even super admin in IT). */
const canSeeHrPrivate = (c: Ctx) => isHrRole(c);

function agentCanSee(c: Ctx, t: TicketDoc) {
  if (!agentTeams(c).includes(t.assigned_team)) return false;
  if (t.hr_private && !canSeeHrPrivate(c)) return false;
  if (c.role === 'hr_executive' && t.assigned_team === 'HR') return inScope(c, empById(t.requester_id));
  return true;
}

function serializeTicket(c: Ctx, t: TicketDoc) {
  const agent = agentCanSee(c, t);
  return {
    ...t,
    requester: empRef(t.requester_id),
    assignee: empRef(t.assigned_to),
    events: agent ? t.events : t.events.filter((e) => e.visibility === 'public'),
    can_act: agent,
    is_requester: t.requester_id === c.employee.id,
  };
}

function loadTicket(c: Ctx, id: string) {
  const t = tickets().find((x) => x.id === id || x.ticket_no === id);
  if (!t) notFound('Request');
  if (t.requester_id !== c.employee.id && !agentCanSee(c, t)) notFound('Request');
  return t;
}

function teamAgents(team: Team) {
  const dep = team === 'IT' ? 'dep_it' : 'dep_hr';
  return col.employees().filter((e) => e.department_id === dep && e.status !== 'exited');
}

function touch(t: TicketDoc, e: TicketEventDoc) {
  t.events.push(e); // append-only: status history is immutable
  t.updated_at = e.timestamp;
}

function registerTicketEngine(prefix: string) {
  mock.post(prefix, (req) => {
    const c = ctx(req);
    c.require('self.requests.create');
    const b = req.body ?? {};
    const category = b.category as Team;
    if (category !== 'IT' && category !== 'HR') badRequest('Choose IT or HR.', { category: 'Required' });
    if (!SUBCATEGORIES[category].includes(b.subcategory)) badRequest('Choose a valid subcategory.', { subcategory: 'Required' });
    const priority = (['low', 'medium', 'high', 'urgent'] as const).includes(b.priority) ? (b.priority as TicketDoc['priority']) : 'medium';
    const created = nowIso();
    const t: TicketDoc = {
      id: newId('tkt'),
      ticket_no: seq(tickets(), 'HD', 100),
      requester_id: c.employee.id,
      category,
      subcategory: b.subcategory,
      subject: requireText(b.subject, 'subject', 5, 'Subject'),
      description: requireText(b.description, 'description', 10, 'Description'),
      priority,
      status: 'open',
      assigned_team: category,
      assigned_to: null,
      hr_private: category === 'HR' && (!!b.hr_private || b.subcategory === 'Personal / confidential'),
      attachment: validateAttachment(b.attachment),
      due_at: new Date(Date.now() + SLA_HOURS[priority] * 3600_000).toISOString(),
      created_at: created,
      updated_at: created,
      events: [ev(c.employee.id, 'created', created, { new_value: 'open', file_ref: b.attachment?.name ?? null })],
    };
    db.insert('ess_tickets', t);
    audit(c, 'ticket.create', 'ticket', t.id, null, { ticket_no: t.ticket_no, category });
    if (category === 'IT') teamAgents('IT').forEach((e) => notify(e.id, `New IT request ${t.ticket_no}`, t.subject, `/helpdesk/${t.id}`));
    else notifyRole('hr_manager', `New HR request ${t.ticket_no}`, t.hr_private ? 'HR-private request' : t.subject, `/helpdesk/${t.id}`);
    return serializeTicket(c, t);
  });

  mock.get(`${prefix}/mine`, (req) => {
    const c = ctx(req);
    let items = tickets().filter((t) => t.requester_id === c.employee.id);
    if (req.query.status === 'active') items = items.filter((t) => t.status !== 'closed' && t.status !== 'resolved');
    else if (req.query.status) items = items.filter((t) => t.status === req.query.status);
    items = items.filter((t) => textMatch(req.query.q, t.subject, t.ticket_no, t.subcategory));
    items.sort((a, b) => b.updated_at.localeCompare(a.updated_at));
    return paginate(items.map((t) => serializeTicket(c, t)), req.query);
  });

  mock.get(`${prefix}/queue`, (req) => {
    const c = ctx(req);
    c.require('helpdesk.agent');
    const q = req.query;
    let items = tickets().filter((t) => agentCanSee(c, t));
    if (q.team) items = items.filter((t) => t.assigned_team === q.team);
    if (q.status === 'active' || !q.status) items = items.filter((t) => t.status !== 'closed' && t.status !== 'resolved');
    else if (q.status !== 'all') items = items.filter((t) => t.status === q.status);
    if (q.assigned === 'me') items = items.filter((t) => t.assigned_to === c.employee.id);
    if (q.assigned === 'unassigned') items = items.filter((t) => !t.assigned_to);
    if (q.priority) items = items.filter((t) => t.priority === q.priority);
    items = items.filter((t) => textMatch(q.q, t.subject, t.ticket_no, nameOf(t.requester_id), t.subcategory));
    items.sort((a, b) => PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority] || a.created_at.localeCompare(b.created_at));
    return { ...paginate(items.map((t) => serializeTicket(c, t)), q), teams: agentTeams(c) };
  });

  mock.get(`${prefix}/agents`, (req) => {
    const c = ctx(req);
    c.require('helpdesk.agent');
    const team = (req.query.team as Team) ?? 'IT';
    return teamAgents(team).map((e) => empRef(e.id));
  });

  mock.get(`${prefix}/:id`, (req) => {
    const c = ctx(req);
    return serializeTicket(c, loadTicket(c, req.params.id!));
  });

  mock.post(`${prefix}/:id/assign`, (req) => {
    const c = ctx(req);
    c.require('helpdesk.agent');
    const t = loadTicket(c, req.params.id!);
    if (!agentCanSee(c, t)) forbidden();
    if (t.status === 'closed') conflict('INVALID_TRANSITION', 'Closed requests cannot be reassigned. Reopen it first.');
    const team = (req.body?.team as Team | undefined) ?? t.assigned_team;
    if (team !== t.assigned_team) {
      if (t.hr_private && team === 'IT') throw new MockError(422, 'HR_PRIVATE_RESTRICTED', 'HR-private requests cannot be routed to the IT team.');
      touch(t, ev(c.employee.id, 'team_changed', nowIso(), { old_value: t.assigned_team, new_value: team, visibility: 'public' }));
      t.assigned_team = team;
      t.assigned_to = null;
    }
    const to = req.body?.assigned_to === 'me' ? c.employee.id : (req.body?.assigned_to as string | null | undefined);
    if (to) {
      if (!teamAgents(team).some((e) => e.id === to) && c.role !== 'super_admin') badRequest('The selected agent is not in that team.', { assigned_to: 'Not a team agent' });
      const old = t.assigned_to;
      t.assigned_to = to;
      if (t.status === 'open') t.status = 'assigned';
      touch(t, ev(c.employee.id, 'assigned', nowIso(), { old_value: old ? nameOf(old) : null, new_value: nameOf(to) }));
      if (to !== c.employee.id) notify(to, `Request ${t.ticket_no} assigned to you`, t.subject, `/helpdesk/${t.id}`);
    }
    audit(c, 'ticket.assign', 'ticket', t.id, null, { team, assigned_to: t.assigned_to });
    return serializeTicket(c, t);
  });

  mock.post(`${prefix}/:id/comments`, (req) => {
    const c = ctx(req);
    const t = loadTicket(c, req.params.id!);
    const agent = agentCanSee(c, t);
    const message = requireText(req.body?.message, 'message', 2, 'Comment');
    const visibility = agent && req.body?.visibility === 'internal' ? 'internal' : 'public';
    if (t.status === 'closed') conflict('INVALID_TRANSITION', 'This request is closed. Reopen it to add comments.');
    touch(t, ev(c.employee.id, 'comment', nowIso(), { comment: message, visibility, file_ref: req.body?.file_ref ?? null }));
    if (!agent && t.status === 'awaiting_info') {
      touch(t, ev(c.employee.id, 'status_changed', nowIso(), { old_value: 'awaiting_info', new_value: 'in_progress', comment: 'Requester replied' }));
      t.status = 'in_progress';
    }
    if (visibility === 'public') {
      if (t.requester_id === c.employee.id) notify(t.assigned_to, `Reply on ${t.ticket_no}`, message, `/helpdesk/${t.id}`);
      else notify(t.requester_id, `Update on ${t.ticket_no}`, message, `/helpdesk/${t.id}`);
    }
    return serializeTicket(c, t);
  });

  mock.patch(`${prefix}/:id/status`, (req) => {
    const c = ctx(req);
    const t = loadTicket(c, req.params.id!);
    const agent = agentCanSee(c, t);
    const to = req.body?.status as TStatus;
    const note = String(req.body?.note ?? '').trim();
    const from = t.status;
    const agentMoves: Record<TStatus, TStatus[]> = {
      open: ['in_progress', 'resolved'],
      assigned: ['in_progress', 'awaiting_info', 'resolved'],
      in_progress: ['awaiting_info', 'resolved'],
      awaiting_info: ['in_progress', 'resolved'],
      resolved: ['closed'],
      closed: [],
    };
    const requesterMoves: Partial<Record<TStatus, TStatus[]>> = { resolved: ['closed'], open: ['closed'], assigned: ['closed'] };
    const allowed = agent ? agentMoves[from] : t.requester_id === c.employee.id ? requesterMoves[from] ?? [] : [];
    if (!allowed.includes(to)) conflict('INVALID_TRANSITION', `Cannot move a request from ${from.replace('_', ' ')} to ${String(to).replace('_', ' ')}.`);
    if ((to === 'awaiting_info' || to === 'resolved') && note.length < 3) badRequest(to === 'resolved' ? 'Add a resolution note.' : 'Say what information you need.', { note: 'Required' });
    t.status = to;
    if (to === 'resolved') t.resolved_at = nowIso();
    if (to === 'closed') t.closed_at = nowIso();
    if (to === 'in_progress' && !t.assigned_to && agent) t.assigned_to = c.employee.id;
    touch(t, ev(c.employee.id, to === 'awaiting_info' ? 'info_requested' : 'status_changed', nowIso(), { old_value: from, new_value: to, comment: note || undefined }));
    audit(c, 'ticket.status', 'ticket', t.id, { status: from }, { status: to });
    if (t.requester_id !== c.employee.id)
      notify(t.requester_id, `${t.ticket_no}: ${to === 'awaiting_info' ? 'information needed' : to.replace('_', ' ')}`, note || t.subject, `/helpdesk/${t.id}`);
    return serializeTicket(c, t);
  });

  mock.post(`${prefix}/:id/reopen`, (req) => {
    const c = ctx(req);
    const t = loadTicket(c, req.params.id!);
    if (t.status !== 'resolved' && t.status !== 'closed') conflict('INVALID_TRANSITION', 'Only resolved or closed requests can be reopened.');
    if (t.status === 'closed' && t.closed_at && dayjs().diff(dayjs(t.closed_at), 'day') > 14)
      conflict('REOPEN_WINDOW_EXPIRED', 'Requests closed more than 14 days ago cannot be reopened — please raise a new request.');
    const reason = requireText(req.body?.reason, 'reason', 3, 'Reason');
    const from = t.status;
    t.status = t.assigned_to ? 'in_progress' : 'open';
    t.resolved_at = null;
    t.closed_at = null;
    touch(t, ev(c.employee.id, 'reopened', nowIso(), { old_value: from, new_value: t.status, comment: reason }));
    notify(t.assigned_to, `${t.ticket_no} reopened`, reason, `/helpdesk/${t.id}`);
    return serializeTicket(c, t);
  });
}

/* ================================================================== */
/* Complaint board & feedback (§31.7)                                 */
/* ================================================================== */

interface CaseActionDoc {
  id: string;
  action: 'submitted' | 'assigned' | 'note' | 'info_requested' | 'response' | 'status_changed' | 'closed';
  note?: string;
  actor_id: string;
  actor_name: string;
  visibility: 'submitter' | 'internal';
  timestamp: string;
}

interface CaseDoc {
  id: string;
  case_no: string;
  type: 'complaint' | 'feedback' | 'suggestion';
  category: string;
  subject: string;
  description: string;
  confidentiality: 'normal' | 'confidential' | 'anonymous';
  /** Protected link kept so the submitter can track the case; never returned to reviewers for anonymous cases. */
  submitter_id: string;
  status: 'submitted' | 'under_review' | 'awaiting_info' | 'action_taken' | 'closed';
  assigned_to: string | null;
  outcome_note?: string | null;
  created_at: string;
  updated_at: string;
  closed_at?: string | null;
  actions: CaseActionDoc[];
}

function seedCases(): CaseDoc[] {
  const a = (actor: string, action: CaseActionDoc['action'], h: number, note?: string, visibility: CaseActionDoc['visibility'] = 'submitter', anon = false): CaseActionDoc => ({
    id: newId('cact'),
    action,
    note,
    actor_id: actor,
    actor_name: anon ? 'Submitter (anonymous)' : nameOf(actor),
    visibility,
    timestamp: hoursAgo(h),
  });
  return [
    {
      id: 'case_11',
      case_no: 'CASE-2026-0011',
      type: 'complaint',
      category: 'Facilities & safety',
      subject: 'Block B service lift out of order — delays patient transfers',
      description: 'The Block B service lift has been out of order for 5 days. Patients from General Ward are being moved via the main lift, causing 20–30 minute delays for OT transfers.',
      confidentiality: 'normal',
      submitter_id: 'emp_017',
      status: 'under_review',
      assigned_to: 'emp_010',
      created_at: hoursAgo(72),
      updated_at: hoursAgo(40),
      actions: [
        a('emp_017', 'submitted', 72),
        a('emp_001', 'assigned', 60, `Assigned to ${nameOf('emp_010')}`, 'internal'),
        a('emp_010', 'note', 48, 'Spoke to Facilities — lift vendor spare part arrives Thursday.', 'internal'),
        a('emp_010', 'response', 40, 'Thank you for raising this. Facilities has escalated with the lift vendor; repair expected this week. Interim: porters assigned to Block B for OT transfers.'),
      ],
    },
    {
      id: 'case_12',
      case_no: 'CASE-2026-0012',
      type: 'complaint',
      category: 'Workplace conduct',
      subject: 'Repeated inappropriate remarks during night shift',
      description: 'During night shifts over the last month, a colleague has repeatedly made inappropriate remarks. I would like this handled confidentially.',
      confidentiality: 'confidential',
      submitter_id: 'emp_008',
      status: 'submitted',
      assigned_to: null,
      created_at: hoursAgo(20),
      updated_at: hoursAgo(20),
      actions: [a('emp_008', 'submitted', 20)],
    },
    {
      id: 'case_13',
      case_no: 'CASE-2026-0013',
      type: 'suggestion',
      category: 'Canteen & amenities',
      subject: 'Keep the staff canteen open for night shift breaks',
      description: 'Night shift staff have no hot food after 11 PM. A limited menu between 1 AM and 3 AM would help a lot.',
      confidentiality: 'anonymous',
      submitter_id: 'emp_014',
      status: 'action_taken',
      assigned_to: 'emp_001',
      created_at: hoursAgo(240),
      updated_at: hoursAgo(30),
      actions: [
        a('emp_014', 'submitted', 240, undefined, 'submitter', true),
        a('emp_001', 'response', 30, 'Pilot approved: limited canteen menu 1–3 AM from next Monday for 4 weeks.'),
      ],
    },
  ];
}

const cases = () => db.collection<CaseDoc>('ess_cases', seedCases);

function reviewerCanSee(c: Ctx, k: CaseDoc) {
  if (!c.can('complaints.review')) return false;
  // Confidential/anonymous cases: designated senior reviewers only — never managers by default.
  if (k.confidentiality !== 'normal') return isSeniorReviewer(c);
  if (k.submitter_id === c.employee.id) return true;
  return inScope(c, empById(k.submitter_id));
}

function serializeCase(c: Ctx, k: CaseDoc) {
  const reviewer = reviewerCanSee(c, k);
  const mine = k.submitter_id === c.employee.id;
  const showSubmitter = mine || k.confidentiality !== 'anonymous';
  return {
    id: k.id,
    case_no: k.case_no,
    type: k.type,
    category: k.category,
    subject: k.subject,
    description: k.description,
    confidentiality: k.confidentiality,
    submitter: showSubmitter ? empRef(k.submitter_id) : null,
    is_mine: mine,
    status: k.status,
    assigned_to: reviewer ? k.assigned_to : null,
    assignee: reviewer ? empRef(k.assigned_to) : null,
    outcome_note: k.outcome_note ?? null,
    created_at: k.created_at,
    updated_at: k.updated_at,
    closed_at: k.closed_at ?? null,
    actions: (reviewer ? k.actions : k.actions.filter((a) => a.visibility === 'submitter')).map(({ actor_id: _a, ...rest }) => rest),
  };
}

function loadCase(c: Ctx, id: string) {
  const k = cases().find((x) => x.id === id);
  if (!k || (k.submitter_id !== c.employee.id && !reviewerCanSee(c, k))) notFound('Case');
  return k;
}

function caseReviewers() {
  return col
    .users()
    .filter((u) => u.status === 'active' && u.roles.some((r) => r === 'hr_manager' || r === 'hr_executive'))
    .map((u) => ({ ...empRef(u.employee_id)!, senior: u.roles.includes('hr_manager') }));
}

/* ================================================================== */
/* Separation (§31.1)                                                 */
/* ================================================================== */

type SepStatus = 'pending_manager' | 'pending_hr' | 'approved' | 'completed' | 'withdrawn';

interface SepDoc {
  id: string;
  sep_no: string;
  employee_id: string;
  initiated_by: string;
  separation_type: 'resignation' | 'retirement' | 'contract_end' | 'termination';
  reason_category: string;
  reason: string;
  submitted_at: string;
  notice_period_days: number;
  earliest_lwd: string;
  proposed_lwd: string;
  early_release_requested: boolean;
  confirmed_lwd: string | null;
  status: SepStatus;
  manager_comment?: string | null;
  manager_recommendation?: 'supported' | 'not_supported' | null;
  hr_comment?: string | null;
  exit_record: {
    handover_status: 'not_started' | 'in_progress' | 'completed';
    exit_interview: null | { conducted_on: string; interviewer_name?: string; primary_reason: string; would_rejoin: 'yes' | 'no' | 'maybe'; rating: number; comments?: string };
    document_refs: string[];
    separation_date: string | null;
  };
  access_revocation_at?: string | null;
  fnf_status?: 'not_started' | 'initiated' | 'settled';
  events: { id: string; title: string; note?: string; actor_name: string; timestamp: string }[];
  created_at: string;
  updated_at: string;
}

interface TaskDoc {
  id: string;
  separation_id: string;
  department: 'IT' | 'Finance' | 'Admin' | 'Department' | 'HR';
  title: string;
  owner_id: string;
  due_date: string;
  status: 'pending' | 'in_progress' | 'completed' | 'waived';
  remarks?: string | null;
  completed_at?: string | null;
  created_at: string;
}

function sepEvent(title: string, actor: string, at = nowIso(), note?: string) {
  return { id: newId('sev'), title, note, actor_name: actor, timestamp: at };
}

function seedSeparations(): SepDoc[] {
  const sub1 = dayjs().subtract(42, 'day');
  const lwd1 = sub1.add(60, 'day').format('YYYY-MM-DD');
  const sub2 = dayjs().subtract(1, 'day');
  return [
    {
      id: 'sep_1',
      sep_no: 'SEP-2026-0007',
      employee_id: 'emp_022',
      initiated_by: 'emp_022',
      separation_type: 'resignation',
      reason_category: 'relocation',
      reason: 'Relocating to Kochi to be closer to family. Thank you for the support over the years.',
      submitted_at: sub1.toISOString(),
      notice_period_days: 60,
      earliest_lwd: lwd1,
      proposed_lwd: lwd1,
      early_release_requested: false,
      confirmed_lwd: lwd1,
      status: 'approved',
      manager_comment: 'Supported. Handover plan agreed with charge nurse.',
      manager_recommendation: 'supported',
      hr_comment: 'LWD confirmed per 60-day notice.',
      exit_record: { handover_status: 'in_progress', exit_interview: null, document_refs: ['Resignation letter.pdf'], separation_date: null },
      access_revocation_at: `${lwd1}T18:00:00Z`,
      fnf_status: 'not_started',
      events: [
        sepEvent('Resignation submitted', 'Suresh Babu', sub1.toISOString()),
        sepEvent('Manager supported', 'Joseph Mathew', sub1.add(1, 'day').toISOString(), 'Handover plan agreed with charge nurse.'),
        sepEvent('Approved by HR — LWD confirmed', 'Ananya Rao', sub1.add(3, 'day').toISOString(), `Confirmed LWD ${lwd1}`),
        sepEvent('Clearance tasks created (5)', 'Ananya Rao', sub1.add(3, 'day').toISOString()),
      ],
      created_at: sub1.toISOString(),
      updated_at: sub1.add(3, 'day').toISOString(),
    },
    {
      id: 'sep_2',
      sep_no: 'SEP-2026-0008',
      employee_id: 'emp_023',
      initiated_by: 'emp_023',
      separation_type: 'resignation',
      reason_category: 'higher_studies',
      reason: 'I have secured admission for an MSc Nursing programme starting in January.',
      submitted_at: sub2.toISOString(),
      notice_period_days: 60,
      earliest_lwd: sub2.add(60, 'day').format('YYYY-MM-DD'),
      proposed_lwd: sub2.add(40, 'day').format('YYYY-MM-DD'),
      early_release_requested: true,
      confirmed_lwd: null,
      status: 'pending_manager',
      exit_record: { handover_status: 'not_started', exit_interview: null, document_refs: [], separation_date: null },
      fnf_status: 'not_started',
      events: [sepEvent('Resignation submitted', 'Divya Krishnan', sub2.toISOString(), 'Early release requested (20 days before notice end).')],
      created_at: sub2.toISOString(),
      updated_at: sub2.toISOString(),
    },
  ];
}

function seedTasks(): TaskDoc[] {
  const s = seedSeparations()[0]!;
  const lwd = dayjs(s.confirmed_lwd!);
  const created = dayjs(s.submitted_at).add(3, 'day').toISOString();
  const t = (n: number, department: TaskDoc['department'], title: string, owner: string, dueOffset: number, status: TaskDoc['status'], remarks?: string): TaskDoc => ({
    id: `clr_${n}`,
    separation_id: s.id,
    department,
    title,
    owner_id: owner,
    due_date: lwd.subtract(dueOffset, 'day').format('YYYY-MM-DD'),
    status,
    remarks: remarks ?? null,
    completed_at: status === 'completed' ? hoursAgo(30) : null,
    created_at: created,
  });
  return [
    t(1, 'IT', 'Revoke HIS/EMR, email and Wi-Fi access at LWD; collect issued tablet', 'emp_007', 0, 'pending'),
    t(2, 'Finance', 'Recover salary advance balance; confirm loan/dues for F&F', 'emp_006', 3, 'in_progress', 'Advance of ₹15,000 — ₹5,000 outstanding.'),
    t(3, 'Admin', 'Return staff ID card, locker key and uniforms', 'emp_010', 1, 'completed', 'Locker key returned; ID card on LWD.'),
    t(4, 'Department', 'Patient-care handover and ward asset checklist', 'emp_005', 2, 'in_progress'),
    t(5, 'HR', 'Relieving letter, experience certificate and PF transfer forms', 'emp_010', 0, 'pending'),
  ];
}

const separations = () => db.collection<SepDoc>('ess_separations', seedSeparations);
const clearanceTasks = () => db.collection<TaskDoc>('ess_clearance_tasks', seedTasks);

const REASON_LABELS: Record<string, string> = {
  better_opportunity: 'Better opportunity',
  higher_studies: 'Higher studies',
  relocation: 'Relocation',
  personal_family: 'Personal / family',
  health: 'Health',
  compensation: 'Compensation',
  work_environment: 'Work environment',
  retirement: 'Retirement',
  other: 'Other',
};

function serializeSep(s: SepDoc) {
  const tasks = clearanceTasks().filter((t) => t.separation_id === s.id);
  return {
    ...s,
    employee: empRef(s.employee_id),
    initiated_by_name: nameOf(s.initiated_by),
    clearance: { total: tasks.length, done: tasks.filter((t) => t.status === 'completed' || t.status === 'waived').length },
  };
}

function serializeTask(t: TaskDoc) {
  const s = separations().find((x) => x.id === t.separation_id);
  return { ...t, owner: empRef(t.owner_id), employee: s ? empRef(s.employee_id) : null };
}

function canViewSep(c: Ctx, s: SepDoc) {
  if (s.employee_id === c.employee.id) return true;
  if (c.can('separation.manage') && inScope(c, empById(s.employee_id))) return true;
  if (empById(s.employee_id)?.reporting_manager_id === c.employee.id) return true;
  return col.approvals().some((a) => a.entity_type === 'separation' && a.entity_id === s.id && a.approver_id === c.employee.id);
}

function loadSep(c: Ctx, id: string) {
  const s = separations().find((x) => x.id === id);
  if (!s || !canViewSep(c, s)) notFound('Separation');
  return s;
}

function requireHrFor(c: Ctx, s: SepDoc) {
  c.require('separation.manage');
  if (!inScope(c, empById(s.employee_id))) forbidden();
  if (s.employee_id === c.employee.id) throw new MockError(403, 'SELF_APPROVAL_FORBIDDEN', 'You cannot process your own separation.');
}

function routeSeparationApproval(s: SepDoc) {
  const emp = empById(s.employee_id)!;
  const approver = approverFor(emp.id);
  const summary = `${REASON_LABELS[s.reason_category] ?? s.reason_category} · proposed LWD ${dayjs(s.proposed_lwd).format('DD MMM YYYY')} · notice ${s.notice_period_days} days${s.early_release_requested ? ' · early release requested' : ''}`;
  const base = {
    entity_type: 'separation',
    entity_id: s.id,
    module: 'separation',
    title: `Resignation — ${emp.full_name}`,
    summary,
    link: `/separations/${s.id}`,
    requester_id: emp.id,
    meta: {
      reason_category: REASON_LABELS[s.reason_category] ?? s.reason_category,
      proposed_lwd: s.proposed_lwd,
      earliest_lwd: s.earliest_lwd,
      notice_period_days: s.notice_period_days,
      early_release_requested: s.early_release_requested,
      note: 'Manager confirms support and notice; HR confirms the final last working day.',
    },
  };
  if (approver) createApproval({ ...base, approver_id: approver, total_steps: 2 });
  else {
    s.status = 'pending_hr';
    createApproval({ ...base, approver_role: 'hr_manager', total_steps: 1 });
  }
}

/* ================================================================== */
/* Announcements, directory, birthdays                                */
/* ================================================================== */

interface AnnDoc {
  id: string;
  title: string;
  body: string;
  category: 'general' | 'clinical' | 'hr' | 'it' | 'event' | 'safety';
  priority: 'normal' | 'important' | 'urgent';
  audience: { type: 'all' | 'facility' | 'department'; facility_id?: string | null; department_id?: string | null };
  pinned: boolean;
  author_id: string;
  published_at: string;
  expires_at?: string | null;
}

function seedAnnouncements(): AnnDoc[] {
  return [
    { id: 'ann_1', title: 'Fire safety mock drill — Block A, Thursday 3 PM', body: 'A fire evacuation mock drill will be held in Block A on Thursday at 3:00 PM.\n\nClinical areas will receive a 10-minute advance call. ICU and OT will continue care in place per the drill plan. Please make sure you know your nearest assembly point (marked on every floor).', category: 'safety', priority: 'important', audience: { type: 'facility', facility_id: 'fac_main' }, pinned: true, author_id: 'emp_001', published_at: hoursAgo(5), expires_at: daysFromNow(4) },
    { id: 'ann_2', title: 'Revised hand-hygiene audit schedule for December', body: 'Infection Control will run weekly hand-hygiene audits across all wards in December. Results will be shared at the monthly quality meeting. Thank you for keeping compliance above 90%.', category: 'clinical', priority: 'normal', audience: { type: 'all' }, pinned: false, author_id: 'emp_002', published_at: hoursAgo(26) },
    { id: 'ann_3', title: 'HIS downtime: Sunday 2–4 AM (planned upgrade)', body: 'The Hospital Information System will be unavailable on Sunday between 2:00 and 4:00 AM for a planned upgrade. Use downtime paper forms (available at every nursing station) and back-enter within 24 hours.', category: 'it', priority: 'urgent', audience: { type: 'all' }, pinned: true, author_id: 'emp_007', published_at: hoursAgo(10), expires_at: daysFromNow(6) },
    { id: 'ann_4', title: 'ICU team huddle moved to 7:45 AM', body: 'From Monday, the ICU morning huddle will start at 7:45 AM in the ICU seminar room to align with the new shift handover time.', category: 'clinical', priority: 'normal', audience: { type: 'department', facility_id: 'fac_main', department_id: 'dep_icu' }, pinned: false, author_id: 'emp_004', published_at: hoursAgo(50) },
    { id: 'ann_5', title: 'Annual staff health check-up camp', body: 'The annual staff health check-up camp runs 10–14 December in the OPD block. Book a slot via HR Help Desk (category: Benefits & insurance). Fasting required for blood tests.', category: 'hr', priority: 'normal', audience: { type: 'all' }, pinned: false, author_id: 'emp_001', published_at: hoursAgo(80) },
    { id: 'ann_6', title: 'Christmas celebration at Northside Centre', body: 'Join us for carols and cake in the Northside atrium on 24 December, 4 PM. Families of NICU patients are welcome.', category: 'event', priority: 'normal', audience: { type: 'facility', facility_id: 'fac_north' }, pinned: false, author_id: 'emp_020', published_at: hoursAgo(30) },
  ];
}

const announcements = () => db.collection<AnnDoc>('ess_announcements', seedAnnouncements);
const canManageAnnouncements = (c: Ctx) => c.can(['announcements.manage', 'org.edit']);

function audienceLabel(a: AnnDoc['audience']) {
  if (a.type === 'all') return 'Everyone';
  if (a.type === 'facility') return facName(a.facility_id) ?? 'Facility';
  return `${deptName(a.department_id) ?? 'Department'}${a.facility_id ? ` · ${col.facilities().find((f: any) => f.id === a.facility_id)?.code ?? ''}` : ''}`;
}

function inAudience(e: Pick<Emp, 'facility_id' | 'department_id'>, a: AnnDoc['audience']) {
  if (a.type === 'all') return true;
  if (a.type === 'facility') return e.facility_id === a.facility_id;
  return e.department_id === a.department_id;
}

const serializeAnn = (a: AnnDoc) => ({ ...a, author_name: nameOf(a.author_id), audience_label: audienceLabel(a.audience) });

/** Official desk line — the directory never returns personal mobile numbers. */
function officialPhone(e: Emp) {
  const n = Number(e.id.replace(/\D/g, '')) || 0;
  return (e as any).official_phone ?? `+91 80 4012 ${String(3000 + n * 7).padStart(4, '0')}`;
}

interface BdayPref {
  id: string; // employee id
  visibility: 'everyone' | 'department' | 'hidden';
  notify_me: boolean;
}
const birthdayPrefs = () => db.collection<BdayPref>('ess_birthday_prefs', () => [{ id: 'emp_016', visibility: 'hidden', notify_me: false }]);
const birthdayDispatch = () => db.collection<{ id: string; recipient: string; event: string; sent_at: string; delivery_status: string }>('ess_birthday_dispatch', () => []);
const prefFor = (empId: string): BdayPref => birthdayPrefs().find((p) => p.id === empId) ?? { id: empId, visibility: 'everyone', notify_me: true };

function nextBirthday(dob: string) {
  const md = dob.slice(5);
  const now = dayjs().startOf('day');
  let next = dayjs(`${now.year()}-${md}`);
  if (!next.isValid()) next = dayjs(`${now.year()}-03-01`);
  if (next.isBefore(now)) next = next.add(1, 'year');
  return { date: next, days: next.diff(now, 'day') };
}

/** Org policy (assumption): default audience = same facility; 'department' narrows to own department. */
function birthdayVisibleTo(viewer: Emp, e: Emp) {
  const p = prefFor(e.id);
  if (p.visibility === 'hidden') return false;
  if (p.visibility === 'department') return viewer.department_id === e.department_id;
  return viewer.facility_id === e.facility_id;
}

function birthdayList(viewer: Emp, withinDays: number) {
  return col
    .employees()
    .filter((e) => e.status !== 'exited' && e.status !== 'pre_joining' && e.dob && birthdayVisibleTo(viewer, e))
    .map((e) => {
      const nb = nextBirthday(e.dob);
      return {
        employee_id: e.id,
        name: e.full_name,
        department: deptName(e.department_id),
        designation: desigName(e.designation_id),
        day_month: nb.date.format('DD MMM'),
        days_away: nb.days,
        is_today: nb.days === 0,
      };
    })
    .filter((b) => b.days_away <= withinDays)
    .sort((a, b) => a.days_away - b.days_away || a.name.localeCompare(b.name));
}

/** Mock of the scheduled birthday job: one in-app notification per recipient/event (dedupe key). */
function runBirthdayJob() {
  const date = today();
  const celebrants = col.employees().filter((e) => e.status !== 'exited' && e.dob && nextBirthday(e.dob).days === 0 && prefFor(e.id).visibility !== 'hidden');
  for (const b of celebrants) {
    for (const u of col.users().filter((x) => x.status === 'active' && x.employee_id !== b.id)) {
      const viewer = empById(u.employee_id);
      if (!viewer || !birthdayVisibleTo(viewer, b) || !prefFor(viewer.id).notify_me) continue;
      const key = `bday:${b.id}:${date}:${u.id}`;
      if (birthdayDispatch().some((d) => d.id === key)) continue;
      db.insert('ess_birthday_dispatch', { id: key, recipient: u.id, event: `birthday:${b.id}`, sent_at: nowIso(), delivery_status: 'sent' });
      notify(viewer.id, `🎂 It's ${b.full_name}'s birthday today`, `${deptName(b.department_id) ?? ''} — send your wishes!`, '/directory');
    }
  }
}

/* ================================================================== */
/* Devices & notification preferences                                 */
/* ================================================================== */

interface DeviceDoc {
  id: string;
  user_id: string;
  device_name: string;
  platform: 'web' | 'android' | 'ios';
  client: string;
  app_version?: string | null;
  location: string;
  ip_masked: string;
  last_seen: string;
  created_at: string;
  current: boolean;
  status: 'active' | 'revoked';
}

const devices = () => db.collection<DeviceDoc>('ess_devices', () => []);

function ensureDevices(userId: string) {
  if (devices().some((d) => d.user_id === userId)) return;
  const base: Omit<DeviceDoc, 'id' | 'device_name' | 'platform' | 'client' | 'last_seen' | 'created_at' | 'current' | 'location' | 'ip_masked' | 'app_version'> = { user_id: userId, status: 'active' };
  [
    { device_name: 'Windows PC', platform: 'web' as const, client: 'Chrome 131 (this browser)', location: 'Bengaluru, IN', ip_masked: '10.0.•••.24', last_seen: nowIso(), created_at: hoursAgo(3), current: true, app_version: null },
    { device_name: 'Samsung Galaxy A54', platform: 'android' as const, client: 'HRMS app', app_version: '2.4.1', location: 'Bengaluru, IN', ip_masked: '49.37.•••.112', last_seen: hoursAgo(9), created_at: hoursAgo(24 * 40), current: false },
    { device_name: 'iPad (Nursing station)', platform: 'ios' as const, client: 'HRMS app', app_version: '2.3.0', location: 'Bengaluru, IN', ip_masked: '10.0.•••.88', last_seen: hoursAgo(24 * 12), created_at: hoursAgo(24 * 90), current: false },
  ].forEach((d) => db.insert('ess_devices', { id: newId('dev'), ...base, ...d }));
}

const NOTIF_CATEGORIES: { category: string; label: string; description: string; mandatory: boolean; defaults: Record<'in_app' | 'email' | 'push' | 'sms', boolean> }[] = [
  { category: 'approvals', label: 'Approvals', description: 'Requests awaiting your decision and decisions on your requests', mandatory: false, defaults: { in_app: true, email: true, push: true, sms: false } },
  { category: 'roster', label: 'Roster & shifts', description: 'Roster published, shift changes, swaps and open shifts', mandatory: true, defaults: { in_app: true, email: false, push: true, sms: false } },
  { category: 'attendance', label: 'Attendance', description: 'Missed-punch reminders and regularisation updates', mandatory: false, defaults: { in_app: true, email: false, push: true, sms: false } },
  { category: 'leave', label: 'Leave', description: 'Leave approvals, rejections and balance alerts', mandatory: false, defaults: { in_app: true, email: true, push: true, sms: false } },
  { category: 'payroll', label: 'Payroll', description: 'Payslip available, reimbursements and tax documents', mandatory: false, defaults: { in_app: true, email: true, push: false, sms: false } },
  { category: 'compliance', label: 'Documents & credentials', description: 'Licence, certification and document expiry reminders', mandatory: true, defaults: { in_app: true, email: true, push: true, sms: false } },
  { category: 'performance', label: 'Performance & training', description: 'Appraisal tasks, goals and mandatory training', mandatory: false, defaults: { in_app: true, email: true, push: false, sms: false } },
  { category: 'helpdesk', label: 'Help desk & requests', description: 'Updates on your IT/HR requests and cases', mandatory: false, defaults: { in_app: true, email: true, push: true, sms: false } },
  { category: 'announcements', label: 'Announcements', description: 'Hospital notices and broadcasts', mandatory: false, defaults: { in_app: true, email: false, push: true, sms: false } },
  { category: 'birthdays', label: 'Birthdays', description: "Colleagues' birthday reminders", mandatory: false, defaults: { in_app: true, email: false, push: false, sms: false } },
  { category: 'security', label: 'Account security', description: 'New sign-ins, password and MFA changes', mandatory: true, defaults: { in_app: true, email: true, push: false, sms: true } },
];

interface PrefDoc {
  id: string; // employee id
  channels: Record<string, Record<'in_app' | 'email' | 'push' | 'sms', boolean>>;
  quiet_hours: { enabled: boolean; start: string; end: string };
}
const notifPrefs = () => db.collection<PrefDoc>('ess_notification_prefs', () => []);

function prefsFor(empId: string) {
  const doc = notifPrefs().find((p) => p.id === empId);
  return {
    categories: NOTIF_CATEGORIES.map((d) => ({
      category: d.category,
      label: d.label,
      description: d.description,
      mandatory: d.mandatory,
      channels: { ...d.defaults, ...(doc?.channels[d.category] ?? {}), ...(d.mandatory ? { in_app: true } : {}) },
    })),
    quiet_hours: doc?.quiet_hours ?? { enabled: false, start: '22:00', end: '07:00' },
  };
}

function savePrefs(c: Ctx, body: any) {
  const cats = Array.isArray(body?.categories) ? body.categories : [];
  const channels: PrefDoc['channels'] = {};
  for (const item of cats) {
    const def = NOTIF_CATEGORIES.find((d) => d.category === item.category);
    if (!def) continue;
    if (def.mandatory && item.channels?.in_app === false)
      throw new MockError(422, 'MANDATORY_CATEGORY', `${def.label} notifications are mandatory by policy and cannot be turned off in-app.`);
    channels[def.category] = { in_app: !!item.channels?.in_app, email: !!item.channels?.email, push: !!item.channels?.push, sms: !!item.channels?.sms };
  }
  const qh = body?.quiet_hours ?? { enabled: false, start: '22:00', end: '07:00' };
  if (qh.enabled && (!/^\d{2}:\d{2}$/.test(qh.start) || !/^\d{2}:\d{2}$/.test(qh.end))) badRequest('Quiet hours need a valid start and end time.');
  const existing = notifPrefs().find((p) => p.id === c.employee.id);
  if (existing) Object.assign(existing, { channels, quiet_hours: qh });
  else db.insert('ess_notification_prefs', { id: c.employee.id, channels, quiet_hours: qh });
  audit(c, 'notification_prefs.update', 'employee', c.employee.id);
  return prefsFor(c.employee.id);
}

/* ================================================================== */
/* Seed shared approvals (only where missing)                          */
/* ================================================================== */

function ensureSeedApprovals() {
  const approvals = col.approvals();
  separations()
    .filter((s) => s.status === 'pending_manager' || s.status === 'pending_hr')
    .forEach((s) => {
      if (!approvals.some((a) => a.entity_type === 'separation' && a.entity_id === s.id)) routeSeparationApproval(s);
    });
  if (!approvals.some((a) => a.entity_type === 'change_request')) {
    db.insert('approvals', {
      id: 'apr_ess_cr1',
      entity_type: 'change_request',
      entity_id: 'chg_seed_1',
      module: 'core_hr',
      title: 'Profile change — phone & present address',
      summary: 'Priya Nair · mobile number and present address update',
      link: '/employees/emp_008',
      requester_id: 'emp_008',
      approver_id: null,
      approver_role: 'hr_manager',
      step_no: 1,
      total_steps: 1,
      status: 'pending',
      created_at: hoursAgo(7),
      meta: { fields: 'Mobile phone, Present address', new_present_address: '42, 5th Cross, HSR Layout, Bengaluru', evidence: 'Rental agreement (PDF)' },
    });
    db.insert('approvals', {
      id: 'apr_ess_cr2',
      entity_type: 'change_request',
      entity_id: 'chg_seed_2',
      module: 'core_hr',
      title: 'Profile change — emergency contact',
      summary: 'Neha Joshi · emergency contact update',
      link: '/employees/emp_017',
      requester_id: 'emp_017',
      approver_id: null,
      approver_role: 'hr_manager',
      step_no: 1,
      total_steps: 1,
      status: 'approved',
      decision_comment: 'Verified with employee.',
      decided_by: 'emp_001',
      decided_at: hoursAgo(20),
      created_at: hoursAgo(30),
      meta: { fields: 'Emergency contact' },
    });
  }
}

/* ================================================================== */
/* Registration                                                       */
/* ================================================================== */

export function registerMock() {
  onApprovalDecision('separation', (a, decision, comment, c) => {
    const s = separations().find((x) => x.id === a.entity_id);
    if (!s || s.status === 'withdrawn' || s.status === 'completed') return;
    if (a.approver_role) {
      // Single-step HR route (no manager): HR approval confirms the proposed LWD.
      if (decision === 'approved') {
        s.status = 'approved';
        s.confirmed_lwd = s.proposed_lwd;
        s.hr_comment = comment ?? null;
        s.access_revocation_at = `${s.proposed_lwd}T18:00:00Z`;
        s.events.push(sepEvent('Approved by HR — LWD confirmed', c.employee.full_name, nowIso(), comment));
      } else {
        s.hr_comment = comment ?? null;
        s.events.push(sepEvent('HR returned for discussion', c.employee.full_name, nowIso(), comment));
      }
    } else {
      s.manager_recommendation = decision === 'approved' ? 'supported' : 'not_supported';
      s.manager_comment = comment ?? null;
      s.status = 'pending_hr';
      s.events.push(sepEvent(decision === 'approved' ? 'Manager supported' : 'Manager did not support — sent to HR', c.employee.full_name, nowIso(), comment));
      notifyRole('hr_manager', `Separation awaiting HR: ${nameOf(s.employee_id)}`, `Manager ${decision === 'approved' ? 'supported' : 'did not support'} the request.`, `/separations/${s.id}`);
    }
    s.updated_at = nowIso();
  });

  ensureSeedApprovals();
  registerTicketEngine('/assistance-requests');
  registerTicketEngine('/tickets');

  /* ---------------- Complaint board & feedback ---------------- */
  mock.post('/employee-cases', (req) => {
    const c = ctx(req);
    c.require('self.requests.create');
    const b = req.body ?? {};
    if (!['complaint', 'feedback', 'suggestion'].includes(b.type)) badRequest('Choose a type.', { type: 'Required' });
    if (!['normal', 'confidential', 'anonymous'].includes(b.confidentiality)) badRequest('Choose a confidentiality level.', { confidentiality: 'Required' });
    if (!b.category) badRequest('Choose a category.', { category: 'Required' });
    const anon = b.confidentiality === 'anonymous';
    const k: CaseDoc = {
      id: newId('case'),
      case_no: seq(cases(), 'CASE', 10),
      type: b.type,
      category: String(b.category),
      subject: requireText(b.subject, 'subject', 5, 'Subject'),
      description: requireText(b.description, 'description', 20, 'Description'),
      confidentiality: b.confidentiality,
      submitter_id: c.employee.id,
      status: 'submitted',
      assigned_to: null,
      created_at: nowIso(),
      updated_at: nowIso(),
      actions: [{ id: newId('cact'), action: 'submitted', actor_id: anon ? 'anonymous' : c.employee.id, actor_name: anon ? 'Submitter (anonymous)' : c.employee.full_name, visibility: 'submitter', timestamp: nowIso() }],
    };
    db.insert('ess_cases', k);
    // Audit records the case only; for anonymous cases the actor is not written to the shared audit log.
    audit(anon ? null : c, 'case.submit', 'employee_case', k.id, null, { case_no: k.case_no, confidentiality: k.confidentiality });
    notifyRole('hr_manager', `New ${k.type} ${k.case_no}`, k.confidentiality === 'normal' ? k.subject : `${titleWord(k.confidentiality)} case — open to view`, `/feedback/${k.id}`);
    return serializeCase(c, k);
  });

  mock.get('/employee-cases/mine', (req) => {
    const c = ctx(req);
    const items = cases()
      .filter((k) => k.submitter_id === c.employee.id)
      .sort((a, b) => b.updated_at.localeCompare(a.updated_at));
    return paginate(items.map((k) => serializeCase(c, k)), req.query);
  });

  mock.get('/employee-cases/queue', (req) => {
    const c = ctx(req);
    c.require('complaints.review');
    const q = req.query;
    let items = cases().filter((k) => reviewerCanSee(c, k));
    if (q.status === 'open' || !q.status) items = items.filter((k) => k.status !== 'closed');
    else if (q.status !== 'all') items = items.filter((k) => k.status === q.status);
    if (q.type) items = items.filter((k) => k.type === q.type);
    if (q.confidentiality) items = items.filter((k) => k.confidentiality === q.confidentiality);
    if (q.assigned === 'me') items = items.filter((k) => k.assigned_to === c.employee.id);
    if (q.assigned === 'unassigned') items = items.filter((k) => !k.assigned_to);
    items = items.filter((k) => textMatch(q.q, k.subject, k.case_no, k.category));
    items.sort((a, b) => b.updated_at.localeCompare(a.updated_at));
    return { ...paginate(items.map((k) => serializeCase(c, k)), q), restricted_hidden: !isSeniorReviewer(c) };
  });

  mock.get('/employee-cases/reviewers', (req) => {
    const c = ctx(req);
    c.require('complaints.review');
    return caseReviewers();
  });

  mock.get('/employee-cases/:id', (req) => {
    const c = ctx(req);
    return serializeCase(c, loadCase(c, req.params.id!));
  });

  mock.post('/employee-cases/:id/assign', (req) => {
    const c = ctx(req);
    c.require('complaints.review');
    const k = loadCase(c, req.params.id!);
    if (!reviewerCanSee(c, k)) forbidden();
    if (k.status === 'closed') conflict('INVALID_TRANSITION', 'Closed cases cannot be reassigned.');
    const to = req.body?.assigned_to === 'me' ? c.employee.id : String(req.body?.assigned_to ?? '');
    const reviewer = caseReviewers().find((r) => r.id === to);
    if (!reviewer && to !== c.employee.id) badRequest('Choose an authorised reviewer.', { assigned_to: 'Not a reviewer' });
    if (k.confidentiality !== 'normal' && reviewer && !reviewer.senior) badRequest('Confidential and anonymous cases can only be assigned to a designated senior reviewer.');
    if (to === k.submitter_id) badRequest('A case cannot be assigned to the person who raised it.');
    k.assigned_to = to;
    if (k.status === 'submitted') k.status = 'under_review';
    k.actions.push({ id: newId('cact'), action: 'assigned', note: `Assigned to ${nameOf(to)}`, actor_id: c.employee.id, actor_name: c.employee.full_name, visibility: 'internal', timestamp: nowIso() });
    k.updated_at = nowIso();
    audit(c, 'case.assign', 'employee_case', k.id, null, { assigned_to: to });
    if (to !== c.employee.id) notify(to, `Case ${k.case_no} assigned to you`, k.confidentiality === 'normal' ? k.subject : 'Restricted case', `/feedback/${k.id}`);
    return serializeCase(c, k);
  });

  mock.post('/employee-cases/:id/actions', (req) => {
    const c = ctx(req);
    const k = loadCase(c, req.params.id!);
    const reviewer = reviewerCanSee(c, k);
    const mine = k.submitter_id === c.employee.id;
    if (k.status === 'closed') conflict('INVALID_TRANSITION', 'This case is closed.');
    const note = requireText(req.body?.note, 'note', 3, 'Note');
    const anon = k.confidentiality === 'anonymous';
    if (!reviewer) {
      if (!mine) forbidden();
      k.actions.push({ id: newId('cact'), action: 'response', note, actor_id: anon ? 'anonymous' : c.employee.id, actor_name: anon ? 'Submitter (anonymous)' : c.employee.full_name, visibility: 'submitter', timestamp: nowIso() });
      if (k.status === 'awaiting_info') k.status = 'under_review';
      notify(k.assigned_to, `Submitter replied on ${k.case_no}`, undefined, `/feedback/${k.id}`);
    } else {
      const action = req.body?.action as CaseActionDoc['action'];
      if (!['note', 'info_requested', 'response', 'status_changed'].includes(action)) badRequest('Unknown action.');
      const visibility: CaseActionDoc['visibility'] = action === 'note' ? 'internal' : action === 'info_requested' || action === 'response' ? 'submitter' : req.body?.visibility === 'submitter' ? 'submitter' : 'internal';
      if (action === 'info_requested') k.status = 'awaiting_info';
      if (action === 'status_changed') {
        const st = req.body?.status as CaseDoc['status'];
        if (!['under_review', 'action_taken'].includes(st)) badRequest('Choose a valid status.');
        k.status = st;
      }
      if (k.status === 'submitted') k.status = 'under_review';
      k.actions.push({ id: newId('cact'), action, note, actor_id: c.employee.id, actor_name: c.employee.full_name, visibility, timestamp: nowIso() });
      if (visibility === 'submitter') notify(k.submitter_id, `Update on your case ${k.case_no}`, action === 'info_requested' ? 'The reviewer needs more information.' : undefined, `/feedback/${k.id}`);
      audit(c, `case.${action}`, 'employee_case', k.id);
    }
    k.updated_at = nowIso();
    return serializeCase(c, k);
  });

  mock.patch('/employee-cases/:id/close', (req) => {
    const c = ctx(req);
    c.require('complaints.review');
    const k = loadCase(c, req.params.id!);
    if (!reviewerCanSee(c, k)) forbidden();
    if (k.status === 'closed') conflict('ALREADY_CLOSED', 'This case is already closed.');
    const note = requireText(req.body?.outcome_note, 'outcome_note', 5, 'Outcome note');
    const share = req.body?.share_with_submitter !== false;
    k.status = 'closed';
    k.closed_at = nowIso();
    k.outcome_note = share ? note : null;
    k.actions.push({ id: newId('cact'), action: 'closed', note, actor_id: c.employee.id, actor_name: c.employee.full_name, visibility: share ? 'submitter' : 'internal', timestamp: nowIso() });
    k.updated_at = nowIso();
    audit(c, 'case.close', 'employee_case', k.id);
    notify(k.submitter_id, `Your case ${k.case_no} was closed`, share ? note : undefined, `/feedback/${k.id}`);
    return serializeCase(c, k);
  });

  /* ---------------- Separation ---------------- */
  mock.get('/separations/mine', (req) => {
    const c = ctx(req);
    const mine = separations()
      .filter((s) => s.employee_id === c.employee.id)
      .sort((a, b) => b.created_at.localeCompare(a.created_at));
    const current = mine.find((s) => s.status !== 'withdrawn' && s.status !== 'completed') ?? null;
    return {
      current: current ? serializeSep(current) : null,
      history: mine.filter((s) => s !== current).map(serializeSep),
      notice_period_days: c.employee.notice_period_days,
      earliest_lwd: daysFromNow(c.employee.notice_period_days),
      employee_status: c.employee.status,
    };
  });

  mock.get('/separations', (req) => {
    const c = ctx(req);
    c.require('separation.manage');
    const q = req.query;
    let items = separations().filter((s) => inScope(c, empById(s.employee_id)));
    if (q.status === 'active' || !q.status) items = items.filter((s) => s.status !== 'withdrawn' && s.status !== 'completed');
    else if (q.status !== 'all') items = items.filter((s) => s.status === q.status);
    items = items.filter((s) => textMatch(q.q, nameOf(s.employee_id), s.sep_no, empById(s.employee_id)?.employee_code));
    items.sort((a, b) => b.updated_at.localeCompare(a.updated_at));
    return paginate(items.map(serializeSep), q);
  });

  mock.post('/separations', (req) => {
    const c = ctx(req);
    const b = req.body ?? {};
    const forOther = b.employee_id && b.employee_id !== c.employee.id;
    if (forOther) c.require('separation.manage');
    else c.require('self.separation.create');
    const emp = forOther ? empById(b.employee_id) : c.employee;
    if (!emp || (forOther && !inScope(c, emp))) notFound('Employee');
    if (emp.status === 'exited') conflict('INVALID_STATE', 'This employee has already exited.');
    if (separations().some((s) => s.employee_id === emp.id && s.status !== 'withdrawn' && s.status !== 'completed'))
      conflict('SEPARATION_EXISTS', 'An active separation request already exists for this employee.');
    if (!REASON_LABELS[b.reason_category]) badRequest('Choose a reason category.', { reason_category: 'Required' });
    const reason = requireText(b.reason, 'reason', 10, 'Reason');
    const proposed = String(b.proposed_lwd ?? '');
    if (!dayjs(proposed).isValid()) badRequest('Enter a proposed last working day.', { proposed_lwd: 'Required' });
    if (dayjs(proposed).isBefore(dayjs().startOf('day'))) badRequest('The last working day cannot be in the past.', { proposed_lwd: 'Must be today or later' });
    const notice = emp.notice_period_days ?? 30;
    const earliest = daysFromNow(notice);
    const early = dayjs(proposed).isBefore(dayjs(earliest));
    if (early && !b.early_release_requested)
      throw new MockError(422, 'NOTICE_PERIOD_SHORT', `Your notice period is ${notice} days (earliest LWD ${dayjs(earliest).format('DD MMM YYYY')}). Tick “request early release” to propose an earlier date.`, { proposed_lwd: 'Earlier than notice period' });
    const s: SepDoc = {
      id: newId('sep'),
      sep_no: seq(separations(), 'SEP', 6),
      employee_id: emp.id,
      initiated_by: c.employee.id,
      separation_type: forOther && ['retirement', 'contract_end', 'termination'].includes(b.separation_type) ? b.separation_type : 'resignation',
      reason_category: b.reason_category,
      reason,
      submitted_at: nowIso(),
      notice_period_days: notice,
      earliest_lwd: earliest,
      proposed_lwd: proposed,
      early_release_requested: early,
      confirmed_lwd: null,
      status: 'pending_manager',
      exit_record: { handover_status: 'not_started', exit_interview: null, document_refs: [], separation_date: null },
      fnf_status: 'not_started',
      events: [sepEvent(forOther ? `Separation initiated by HR (${c.employee.full_name})` : 'Resignation submitted', c.employee.full_name, nowIso(), early ? 'Early release requested.' : undefined)],
      created_at: nowIso(),
      updated_at: nowIso(),
    };
    db.insert('ess_separations', s);
    routeSeparationApproval(s);
    audit(c, 'separation.create', 'separation', s.id, null, { employee_id: emp.id, proposed_lwd: proposed });
    return serializeSep(s);
  });

  mock.get('/separations/:id', (req) => {
    const c = ctx(req);
    return serializeSep(loadSep(c, req.params.id!));
  });

  mock.post('/separations/:id/withdraw', (req) => {
    const c = ctx(req);
    const s = loadSep(c, req.params.id!);
    const self = s.employee_id === c.employee.id;
    if (!self) requireHrFor(c, s);
    if (s.status === 'completed' || s.status === 'withdrawn') conflict('INVALID_STATE', 'This separation can no longer be withdrawn.');
    if (self && s.status === 'approved') conflict('WITHDRAWAL_NEEDS_HR', 'Your resignation is already approved. Please raise an HR help-desk request to discuss withdrawal.');
    const reason = requireText(req.body?.reason, 'reason', 3, 'Reason');
    s.status = 'withdrawn';
    cancelApprovalsFor('separation', s.id);
    clearanceTasks()
      .filter((t) => t.separation_id === s.id && t.status !== 'completed')
      .forEach((t) => (t.status = 'waived'));
    s.events.push(sepEvent('Withdrawn', c.employee.full_name, nowIso(), reason));
    s.updated_at = nowIso();
    audit(c, 'separation.withdraw', 'separation', s.id);
    if (!self) notify(s.employee_id, 'Your separation request was withdrawn by HR', reason, '/me/resignation');
    return serializeSep(s);
  });

  mock.post('/separations/:id/approve', (req) => {
    const c = ctx(req);
    const s = loadSep(c, req.params.id!);
    requireHrFor(c, s);
    if (s.status !== 'pending_hr' && s.status !== 'pending_manager') conflict('ALREADY_DECIDED', 'This separation has already been decided.');
    const lwd = String(req.body?.confirmed_lwd ?? '');
    if (!dayjs(lwd).isValid()) badRequest('Enter the confirmed last working day.', { confirmed_lwd: 'Required' });
    if (dayjs(lwd).isBefore(dayjs().startOf('day'))) badRequest('The confirmed LWD cannot be in the past.', { confirmed_lwd: 'Must be today or later' });
    const overrode = s.status === 'pending_manager';
    cancelApprovalsFor('separation', s.id);
    s.status = 'approved';
    s.confirmed_lwd = lwd;
    s.hr_comment = req.body?.comment ?? null;
    s.access_revocation_at = req.body?.access_revocation_at || `${lwd}T18:00:00Z`;
    s.events.push(sepEvent(`Approved by HR — LWD confirmed ${dayjs(lwd).format('DD MMM YYYY')}`, c.employee.full_name, nowIso(), [overrode ? 'Approved before manager response (HR override).' : '', s.hr_comment ?? ''].filter(Boolean).join(' ') || undefined));
    s.updated_at = nowIso();
    audit(c, 'separation.approve', 'separation', s.id, null, { confirmed_lwd: lwd });
    // Core HR: employee moves to On notice until the exit completes.
    setEmployeeLifecycle(c, s.employee_id, 'on_notice', dayjs().format('YYYY-MM-DD'), `Resignation accepted — LWD ${lwd}`);
    notify(s.employee_id, 'Your resignation has been accepted', `Confirmed last working day: ${dayjs(lwd).format('DD MMM YYYY')}`, '/me/resignation');
    return serializeSep(s);
  });

  mock.get('/separations/:id/clearance-tasks', (req) => {
    const c = ctx(req);
    const s = loadSep(c, req.params.id!);
    return clearanceTasks()
      .filter((t) => t.separation_id === s.id)
      .sort((a, b) => a.due_date.localeCompare(b.due_date))
      .map(serializeTask);
  });

  mock.post('/separations/:id/clearance-tasks', (req) => {
    const c = ctx(req);
    const s = loadSep(c, req.params.id!);
    requireHrFor(c, s);
    if (s.status !== 'approved') conflict('INVALID_STATE', 'Clearance tasks can be created once the separation is approved.');
    const lwd = dayjs(s.confirmed_lwd!);
    const emp = empById(s.employee_id)!;
    const deptHead = emp.reporting_manager_id ?? col.departments().find((d: any) => d.id === emp.department_id)?.head_id ?? 'emp_001';
    const specs: { department: TaskDoc['department']; title: string; owner_id: string; due_date: string }[] = req.body?.template
      ? [
          { department: 'IT', title: 'Revoke system access at LWD; collect issued devices', owner_id: 'emp_007', due_date: lwd.format('YYYY-MM-DD') },
          { department: 'Finance', title: 'Recover advances/loans; confirm dues for F&F', owner_id: 'emp_006', due_date: lwd.subtract(3, 'day').format('YYYY-MM-DD') },
          { department: 'Admin', title: 'Return ID card, locker key, uniforms', owner_id: 'emp_010', due_date: lwd.format('YYYY-MM-DD') },
          { department: 'Department', title: 'Work/patient-care handover and asset checklist', owner_id: deptHead, due_date: lwd.subtract(2, 'day').format('YYYY-MM-DD') },
          { department: 'HR', title: 'Relieving letter, experience certificate, statutory transfer forms', owner_id: 'emp_010', due_date: lwd.format('YYYY-MM-DD') },
        ]
      : [{ department: req.body?.department, title: requireText(req.body?.title, 'title', 3, 'Task'), owner_id: req.body?.owner_id, due_date: req.body?.due_date }];
    const created = specs.map((sp) => {
      if (!['IT', 'Finance', 'Admin', 'Department', 'HR'].includes(sp.department)) badRequest('Choose a department.', { department: 'Required' });
      if (!empById(sp.owner_id)) badRequest('Choose a task owner.', { owner_id: 'Required' });
      if (!dayjs(sp.due_date).isValid()) badRequest('Enter a due date.', { due_date: 'Required' });
      const t: TaskDoc = { id: newId('clr'), separation_id: s.id, department: sp.department, title: sp.title, owner_id: sp.owner_id, due_date: sp.due_date, status: 'pending', remarks: null, completed_at: null, created_at: nowIso() };
      db.insert('ess_clearance_tasks', t);
      notify(t.owner_id, `Clearance task: ${emp.full_name}`, `${t.title} — due ${dayjs(t.due_date).format('DD MMM')}`, '/me/requests');
      return t;
    });
    s.events.push(sepEvent(`Clearance tasks created (${created.length})`, c.employee.full_name));
    s.updated_at = nowIso();
    audit(c, 'separation.clearance.create', 'separation', s.id, null, { count: created.length });
    return created.map(serializeTask);
  });

  mock.get('/clearance-tasks/mine', (req) => {
    const c = ctx(req);
    return clearanceTasks()
      .filter((t) => t.owner_id === c.employee.id && t.status !== 'waived')
      .filter((t) => {
        const s = separations().find((x) => x.id === t.separation_id);
        return s && s.status !== 'withdrawn';
      })
      .sort((a, b) => a.due_date.localeCompare(b.due_date))
      .map(serializeTask);
  });

  mock.patch('/clearance-tasks/:id', (req) => {
    const c = ctx(req);
    const t = clearanceTasks().find((x) => x.id === req.params.id);
    if (!t) notFound('Clearance task');
    const s = separations().find((x) => x.id === t.separation_id)!;
    const hr = c.can('separation.manage') && inScope(c, empById(s.employee_id)) && s.employee_id !== c.employee.id;
    if (!hr && t.owner_id !== c.employee.id) forbidden('Only the task owner or HR can update this task.');
    if (s.status === 'completed' || s.status === 'withdrawn') conflict('INVALID_STATE', 'This separation is closed.');
    const b = req.body ?? {};
    const before = { ...t };
    if (b.status) {
      if (!['pending', 'in_progress', 'completed', 'waived'].includes(b.status)) badRequest('Invalid status.');
      if (b.status === 'waived' && !hr) forbidden('Only HR can waive a clearance task.');
      if (b.status === 'waived' && String(b.remarks ?? '').trim().length < 3) badRequest('A reason is required to waive a task.', { remarks: 'Required' });
      t.status = b.status;
      t.completed_at = b.status === 'completed' ? nowIso() : null;
    }
    if (b.remarks !== undefined) t.remarks = b.remarks;
    if (hr && b.owner_id) t.owner_id = b.owner_id;
    if (hr && b.due_date) t.due_date = b.due_date;
    if (t.status !== before.status) s.events.push(sepEvent(`Clearance — ${t.department}: ${t.status.replace('_', ' ')}`, c.employee.full_name, nowIso(), t.remarks ?? undefined));
    s.updated_at = nowIso();
    audit(c, 'separation.clearance.update', 'clearance_task', t.id, before, { ...t });
    return serializeTask(t);
  });

  mock.put('/separations/:id/exit-record', (req) => {
    const c = ctx(req);
    const s = loadSep(c, req.params.id!);
    requireHrFor(c, s);
    if (s.status !== 'approved') conflict('INVALID_STATE', 'The exit record can be updated only while the separation is approved and not completed.');
    const b = req.body ?? {};
    if (b.handover_status && !['not_started', 'in_progress', 'completed'].includes(b.handover_status)) badRequest('Invalid handover status.');
    if (b.exit_interview) {
      const ei = b.exit_interview;
      if (!dayjs(ei.conducted_on).isValid()) badRequest('Enter the interview date.', { conducted_on: 'Required' });
      if (!ei.primary_reason) badRequest('Enter the primary reason.', { primary_reason: 'Required' });
      const rating = Number(ei.rating);
      if (!(rating >= 1 && rating <= 5)) badRequest('Rating must be 1–5.', { rating: '1–5' });
    }
    const hadInterview = !!s.exit_record.exit_interview;
    s.exit_record = {
      ...s.exit_record,
      handover_status: b.handover_status ?? s.exit_record.handover_status,
      exit_interview: b.exit_interview ? { ...b.exit_interview, rating: Number(b.exit_interview.rating), interviewer_name: b.exit_interview.interviewer_name || c.employee.full_name } : s.exit_record.exit_interview,
      document_refs: Array.isArray(b.document_refs) ? b.document_refs.map(String) : s.exit_record.document_refs,
    };
    s.events.push(sepEvent(!hadInterview && b.exit_interview ? 'Exit interview recorded' : 'Exit record updated', c.employee.full_name));
    s.updated_at = nowIso();
    audit(c, 'separation.exit_record', 'separation', s.id);
    return serializeSep(s);
  });

  mock.post('/separations/:id/complete', (req) => {
    const c = ctx(req);
    const s = loadSep(c, req.params.id!);
    requireHrFor(c, s);
    if (s.status !== 'approved') conflict('INVALID_STATE', 'Only approved separations can be completed.');
    const tasks = clearanceTasks().filter((t) => t.separation_id === s.id);
    if (!tasks.length) conflict('CLEARANCE_PENDING', 'Create and complete clearance tasks before completing the separation.');
    const open = tasks.filter((t) => t.status !== 'completed' && t.status !== 'waived');
    if (open.length) conflict('CLEARANCE_PENDING', `${open.length} clearance task(s) are still open: ${open.map((t) => t.department).join(', ')}.`);
    if (s.exit_record.handover_status !== 'completed') conflict('HANDOVER_PENDING', 'Mark the handover as completed in the exit record first.');
    s.status = 'completed';
    s.exit_record.separation_date = s.confirmed_lwd;
    s.fnf_status = 'initiated';
    s.events.push(sepEvent('Separation completed', c.employee.full_name, nowIso(), `Access revocation scheduled ${dayjs(s.access_revocation_at ?? s.confirmed_lwd).format('DD MMM YYYY, hh:mm A')}; full & final settlement initiated.`));
    s.updated_at = nowIso();
    audit(c, 'separation.complete', 'separation', s.id, null, { separation_date: s.confirmed_lwd, events: ['employee.separated', 'access.revoke_scheduled', 'payroll.fnf_initiated'] });
    // Core HR: record becomes Separated (retained, never deleted) and the login is disabled.
    setEmployeeLifecycle(c, s.employee_id, 'separated', s.confirmed_lwd ?? dayjs().format('YYYY-MM-DD'), 'Separation completed after clearance');
    notifyRole('payroll_officer', `F&F settlement initiated: ${nameOf(s.employee_id)}`, `Separation date ${dayjs(s.confirmed_lwd).format('DD MMM YYYY')}`, '/payroll');
    teamAgents('IT').forEach((e) => notify(e.id, `Access revocation scheduled: ${nameOf(s.employee_id)}`, `At ${dayjs(s.access_revocation_at ?? s.confirmed_lwd).format('DD MMM YYYY, hh:mm A')}`));
    notify(s.employee_id, 'Your separation is complete', 'Your relieving documents will be shared by HR. Thank you for your service.', '/me/resignation');
    return serializeSep(s);
  });

  /* ---------------- Announcements ---------------- */
  mock.get('/announcements', (req) => {
    const c = ctx(req);
    c.require('announcements.view');
    const manage = canManageAnnouncements(c);
    const now = nowIso();
    let items = announcements().filter((a) => (manage && req.query.all === 'true') || (inAudience(c.employee, a.audience) && (!a.expires_at || a.expires_at >= now.slice(0, 10))));
    if (req.query.category) items = items.filter((a) => a.category === req.query.category);
    items = items.filter((a) => textMatch(req.query.q, a.title, a.body));
    items.sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.published_at.localeCompare(a.published_at));
    return { ...paginate(items.map(serializeAnn), req.query), can_manage: manage };
  });

  mock.get('/announcements/:id', (req) => {
    const c = ctx(req);
    c.require('announcements.view');
    const a = announcements().find((x) => x.id === req.params.id);
    if (!a || (!inAudience(c.employee, a.audience) && !canManageAnnouncements(c))) notFound('Announcement');
    return serializeAnn(a);
  });

  mock.post('/announcements', (req) => {
    const c = ctx(req);
    if (!canManageAnnouncements(c)) forbidden();
    const b = req.body ?? {};
    const audience = b.audience ?? { type: 'all' };
    if (!['all', 'facility', 'department'].includes(audience.type)) badRequest('Choose an audience.');
    if (audience.type === 'facility' && !col.facilities().some((f: any) => f.id === audience.facility_id)) badRequest('Choose a facility.', { facility_id: 'Required' });
    if (audience.type === 'department' && !col.departments().some((d: any) => d.id === audience.department_id)) badRequest('Choose a department.', { department_id: 'Required' });
    if (c.scope === 'facility' && (audience.type === 'all' || (audience.facility_id && audience.facility_id !== c.employee.facility_id)))
      forbidden('You can only post announcements for your own facility.');
    const a: AnnDoc = {
      id: newId('ann'),
      title: requireText(b.title, 'title', 5, 'Title'),
      body: requireText(b.body, 'body', 10, 'Message'),
      category: b.category ?? 'general',
      priority: b.priority ?? 'normal',
      audience: { type: audience.type, facility_id: audience.facility_id ?? null, department_id: audience.department_id ?? null },
      pinned: !!b.pinned,
      author_id: c.employee.id,
      published_at: nowIso(),
      expires_at: b.expires_at || null,
    };
    db.insert('ess_announcements', a);
    audit(c, 'announcement.publish', 'announcement', a.id, null, { title: a.title, audience: a.audience });
    col.employees()
      .filter((e) => e.id !== c.employee.id && e.status !== 'exited' && inAudience(e, a.audience))
      .forEach((e) => notify(e.id, `📢 ${a.title}`, a.body.slice(0, 120), `/announcements/${a.id}`));
    return serializeAnn(a);
  });

  /* ---------------- Directory (directory fields only) ---------------- */
  mock.get('/directory', (req) => {
    const c = ctx(req);
    c.require('directory.view');
    const q = req.query;
    let items = col.employees().filter((e) => !['exited', 'pre_joining'].includes(e.status));
    if (q.department_id) items = items.filter((e) => e.department_id === q.department_id);
    if (q.facility_id) items = items.filter((e) => e.facility_id === q.facility_id);
    const rows = items
      .map((e) => ({
        id: e.id,
        name: e.full_name,
        designation: desigName(e.designation_id),
        department: deptName(e.department_id),
        facility: facName(e.facility_id),
        official_email: e.work_email,
        official_phone: officialPhone(e),
      }))
      .filter((r) => textMatch(q.q, r.name, r.department, r.designation))
      .sort((a, b) => a.name.localeCompare(b.name));
    return paginate(rows, q);
  });

  /* ---------------- Birthdays ---------------- */
  mock.get('/birthdays', (req) => {
    const c = ctx(req);
    runBirthdayJob();
    const week = birthdayList(c.employee, 7);
    const next = birthdayList(c.employee, 366).find((b) => b.days_away > 7) ?? null;
    return { today: week.filter((b) => b.is_today), upcoming: week.filter((b) => !b.is_today), next_upcoming: week.length ? null : next };
  });

  mock.get('/employees/me/birthday-preference', (req) => {
    const c = ctx(req);
    const { visibility, notify_me } = prefFor(c.employee.id);
    return { visibility, notify_me };
  });

  mock.patch('/employees/me/birthday-preference', (req) => {
    const c = ctx(req);
    const b = req.body ?? {};
    const cur = prefFor(c.employee.id);
    const next: BdayPref = {
      id: c.employee.id,
      visibility: ['everyone', 'department', 'hidden'].includes(b.visibility) ? b.visibility : cur.visibility,
      notify_me: typeof b.notify_me === 'boolean' ? b.notify_me : cur.notify_me,
    };
    const existing = birthdayPrefs().find((p) => p.id === c.employee.id);
    if (existing) Object.assign(existing, next);
    else db.insert('ess_birthday_prefs', next);
    audit(c, 'birthday_preference.update', 'employee', c.employee.id, cur, next);
    return { visibility: next.visibility, notify_me: next.notify_me };
  });

  /* ---------------- Devices & sessions ---------------- */
  const listDevices = (req: MockRequest) => {
    const c = ctx(req);
    ensureDevices(c.user.id);
    return devices()
      .filter((d) => d.user_id === c.user.id && d.status === 'active')
      .sort((a, b) => Number(b.current) - Number(a.current) || b.last_seen.localeCompare(a.last_seen))
      .map(({ user_id: _u, ...d }) => d);
  };
  const revokeDevice = (req: MockRequest) => {
    const c = ctx(req);
    const d = devices().find((x) => x.id === req.params.id && x.user_id === c.user.id);
    if (!d) notFound('Device');
    if (d.current) conflict('CURRENT_SESSION', 'Use “Sign out” to end the session you are using now.');
    d.status = 'revoked';
    audit(c, 'app.session.revoked', 'device', d.id);
    notify(c.employee.id, 'A device was signed out', `${d.device_name} (${d.client}) was signed out remotely.`, '/me/settings');
    return { ok: true };
  };
  mock.get('/me/devices', listDevices);
  mock.get('/app/devices', listDevices);
  mock.delete('/me/devices/:id', revokeDevice);
  mock.delete('/app/devices/:id', revokeDevice);
  mock.post('/me/devices/revoke-others', (req) => {
    const c = ctx(req);
    ensureDevices(c.user.id);
    const others = devices().filter((d) => d.user_id === c.user.id && d.status === 'active' && !d.current);
    others.forEach((d) => (d.status = 'revoked'));
    audit(c, 'app.session.revoked_all', 'user', c.user.id, null, { count: others.length });
    return { revoked: others.length };
  });
  mock.post('/app/devices', (req) => {
    const c = ctx(req);
    const b = req.body ?? {};
    const d: DeviceDoc = {
      id: newId('dev'),
      user_id: c.user.id,
      device_name: String(b.device_name ?? 'Mobile device'),
      platform: b.platform === 'ios' ? 'ios' : 'android',
      client: 'HRMS app',
      app_version: b.app_version ?? null,
      location: 'Unknown',
      ip_masked: '—',
      last_seen: nowIso(),
      created_at: nowIso(),
      current: false,
      status: 'active',
    };
    db.insert('ess_devices', d);
    return d;
  });

  /* ---------------- Notification preferences ---------------- */
  mock.get('/me/notification-preferences', (req) => prefsFor(ctx(req).employee.id));
  mock.put('/me/notification-preferences', (req) => savePrefs(ctx(req), req.body));
  mock.get('/app/notification-prefs', (req) => prefsFor(ctx(req).employee.id));
  mock.put('/app/notification-prefs', (req) => savePrefs(ctx(req), req.body));

  /* ---------------- BFF (/app) ---------------- */
  mock.get('/app/config', () => ({
    min_version: '2.3.0',
    latest_version: '2.4.1',
    feature_flags: { web_punch: true, selfie_on_punch: false, offline_punch: true, helpdesk: true, complaints: true },
    branding: { app_name: env.appName, primary_color: '#2563eb' },
  }));

  mock.get('/app/requests', (req) => {
    const c = ctx(req);
    const items: any[] = [];
    tickets()
      .filter((t) => t.requester_id === c.employee.id)
      .forEach((t) => {
        const s = serializeTicket(c, t);
        items.push({
          id: t.id,
          kind: 'helpdesk',
          ref_no: t.ticket_no,
          title: t.subject,
          category: `${t.category} · ${t.subcategory}`,
          status: t.status,
          created_at: t.created_at,
          updated_at: t.updated_at,
          link: `/helpdesk/${t.id}`,
          timeline: s.events.map((e) => ({ id: e.id, title: ticketEventTitle(e), note: e.comment, actor: e.actor_name, at: e.timestamp })),
        });
      });
    cases()
      .filter((k) => k.submitter_id === c.employee.id)
      .forEach((k) => {
        const s = serializeCase(c, k);
        items.push({
          id: k.id,
          kind: 'case',
          ref_no: k.case_no,
          title: k.subject,
          category: `${titleWord(k.type)} · ${k.category}`,
          status: k.status,
          created_at: k.created_at,
          updated_at: k.updated_at,
          link: `/feedback/${k.id}`,
          timeline: s.actions.map((a) => ({ id: a.id, title: titleWord(a.action), note: a.note, actor: a.actor_name, at: a.timestamp })),
        });
      });
    separations()
      .filter((s) => s.employee_id === c.employee.id)
      .forEach((s) => {
        items.push({
          id: s.id,
          kind: 'separation',
          ref_no: s.sep_no,
          title: `Resignation — LWD ${dayjs(s.confirmed_lwd ?? s.proposed_lwd).format('DD MMM YYYY')}`,
          category: `Separation · ${REASON_LABELS[s.reason_category] ?? s.reason_category}`,
          status: s.status,
          created_at: s.created_at,
          updated_at: s.updated_at,
          link: '/me/resignation',
          timeline: s.events.map((e) => ({ id: e.id, title: e.title, note: e.note, actor: e.actor_name, at: e.timestamp })),
        });
      });
    let rows = items;
    if (req.query.kind) rows = rows.filter((r) => r.kind === req.query.kind);
    if (req.query.status === 'open') rows = rows.filter((r) => !['closed', 'resolved', 'completed', 'withdrawn'].includes(r.status));
    if (req.query.status === 'closed') rows = rows.filter((r) => ['closed', 'resolved', 'completed', 'withdrawn'].includes(r.status));
    rows = rows.filter((r) => textMatch(req.query.q, r.title, r.ref_no, r.category));
    rows.sort((a, b) => b.updated_at.localeCompare(a.updated_at));
    return paginate(rows, req.query);
  });

  mock.get('/app/approvals', (req) => {
    const c = ctx(req);
    c.require('approvals.view');
    const pending = col.approvals().filter((a) => canDecide(c, a));
    const by_module: Record<string, number> = {};
    pending.forEach((a) => (by_module[a.module] = (by_module[a.module] ?? 0) + 1));
    return { pending: pending.length, by_module, items: pending.slice(0, 10).map((a) => ({ ...a, requester: empRef(a.requester_id) })) };
  });

  /** Aggregated home (fail-soft per card). Other modules' cards are read by their own widgets. */
  mock.get('/app/home', (req) => {
    const c = ctx(req);
    const card = <T,>(fn: () => T) => {
      try {
        return { ok: true as const, data: fn() };
      } catch {
        return { ok: false as const, error: 'Temporarily unavailable' };
      }
    };
    return {
      generated_at: nowIso(),
      cards: {
        approvals: c.can('approvals.view') ? card(() => ({ pending: col.approvals().filter((a) => canDecide(c, a)).length })) : null,
        notifications: card(() => {
          const mine = col.notifications().filter((n) => n.user_id === c.user.id);
          return { unread: mine.filter((n) => !n.read).length, latest: mine.slice(0, 5) };
        }),
        requests: card(() => ({
          open_helpdesk: tickets().filter((t) => t.requester_id === c.employee.id && !['resolved', 'closed'].includes(t.status)).length,
          open_cases: cases().filter((k) => k.submitter_id === c.employee.id && k.status !== 'closed').length,
        })),
        announcements: card(() => announcements().filter((a) => inAudience(c.employee, a.audience)).slice(0, 3).map(serializeAnn)),
        birthdays: card(() => birthdayList(c.employee, 7)),
      },
    };
  });
}

function titleWord(s: string) {
  return s.replace(/_/g, ' ').replace(/^\w/, (ch) => ch.toUpperCase());
}

function ticketEventTitle(e: TicketEventDoc) {
  switch (e.event_type) {
    case 'created':
      return 'Request raised';
    case 'assigned':
      return `Assigned to ${e.new_value}`;
    case 'team_changed':
      return `Routed to ${e.new_value} team`;
    case 'info_requested':
      return 'More information requested';
    case 'reopened':
      return 'Reopened';
    case 'comment':
      return 'Comment';
    default:
      return `Status: ${titleWord(e.new_value ?? '')}`;
  }
}
