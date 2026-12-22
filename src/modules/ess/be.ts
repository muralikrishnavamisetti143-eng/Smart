/**
 * Real-backend (FastAPI) implementations of the ESS api calls, mapped to the SAME frontend types the mock serves.
 * Used only through `viaBackend(...)` in ./api.ts.
 */
import { http } from '@/lib/http';
import { useAuth } from '@/auth/store';
import { orgDictionaries, type BeEmployee } from '@/api/beShapes';
import type { EmployeeRef } from '@/api/lookups';
import type { Paginated } from '@/types/common';
import type {
  Announcement,
  ApprovalItem,
  ApprovalStatus,
  BirthdayPreference,
  BirthdaysResponse,
  CaseAction,
  CaseStatus,
  ClearanceTask,
  DeviceSession,
  DirectoryEntry,
  EmployeeCase,
  ExitRecord,
  MyRequestItem,
  MySeparationResponse,
  NotificationPrefs,
  Separation,
  SeparationStatus,
  Ticket,
  TicketCreate,
  TicketEvent,
  TicketStatus,
} from './types';

type Params = Record<string, string | number | boolean | undefined>;

const get = async <T,>(url: string, params?: Params) => (await http.get<T>(url, { params })).data;
const post = async <T,>(url: string, body?: unknown) => (await http.post<T>(url, body ?? {})).data;
const patch = async <T,>(url: string, body?: unknown) => (await http.patch<T>(url, body)).data;
const put = async <T,>(url: string, body?: unknown) => (await http.put<T>(url, body)).data;
const del = async <T,>(url: string) => (await http.delete<T>(url)).data;

const me = () => useAuth.getState().user;
const iso = (v: unknown) => (v ? String(v) : '');

/** Client-side page of an already filtered list (backend returns the full visible set for these screens). */
function localPage<T>(items: T[], p: Params): Paginated<T> {
  const page = Number(p.page ?? 1) || 1;
  const size = Number(p.page_size ?? 20) || 20;
  return { items: items.slice((page - 1) * size, page * size), total: items.length, page, page_size: size };
}

const match = (q: unknown, ...fields: (string | null | undefined)[]) =>
  !q || fields.some((f) => f?.toLowerCase().includes(String(q).toLowerCase()));

/** Light reference as sent by the backend (ess/refs.py) — already has names. */
interface BeRef {
  id: string;
  employee_id?: string | null;
  employee_code?: string;
  name: string;
  department?: string | null;
  designation?: string | null;
  photo_url?: string | null;
}
const ref = (r?: BeRef | null): EmployeeRef | null =>
  r ? { id: r.id, employee_code: r.employee_code ?? '', name: r.name, department: r.department ?? undefined, designation: r.designation ?? undefined, photo_url: null } : null;

/** Employee brief from core_hr.employee_brief (ids only) → reference with names. */
async function briefRef(id?: string | null, b?: { name: string; employee_code?: string | null; department_id?: string; designation_id?: string } | null): Promise<EmployeeRef | null> {
  if (!id || !b) return null;
  const { dept, desig } = await orgDictionaries();
  return { id, employee_code: b.employee_code ?? '', name: b.name, department: b.department_id ? dept.get(b.department_id)?.name : undefined, designation: b.designation_id ? desig.get(b.designation_id)?.name : undefined, photo_url: null };
}

/** Throw something `apiErrorCode` understands (used when the backend answers "already actioned" with 200). */
function apiError(code: string, message: string): never {
  throw Object.assign(new Error(message), { response: { status: 409, data: { error: { code, message } } } });
}

/* ================================================================================================ */
/* Approvals — unified inbox (/app/approvals: every workflow + swaps + flagged punches + overtime)   */
/* ================================================================================================ */
interface BeInboxItem {
  kind: string;
  source: string;
  id: string;
  instance_id?: string;
  record_id: string;
  key?: string;
  summary?: string | null;
  requester_employee_id?: string | null;
  requester_ref?: BeRef | null;
  module: string;
  title: string;
  link: string;
  step_no: number;
  total_steps: number;
  context?: Record<string, unknown>;
  balance?: unknown;
  created_at: string;
}
interface BeInstance {
  id: string;
  key: string;
  record_id: string;
  requester_employee_id?: string | null;
  requester?: BeRef | null;
  status: ApprovalStatus;
  summary?: string | null;
  context?: Record<string, unknown>;
  module: string;
  title: string;
  link: string;
  step_no: number;
  total_steps: number;
  decided_at?: string | null;
  decision_comment?: string | null;
  decided_by_employee_id?: string | null;
  decided_by_user_id?: string | null;
  created_at: string;
}

const inboxId = (i: BeInboxItem) => (i.source === 'workflow' ? i.instance_id ?? i.id : `${i.kind}:${i.record_id}`);

const fromInbox = (i: BeInboxItem): ApprovalItem => ({
  id: inboxId(i),
  entity_type: i.key ?? i.kind,
  entity_id: i.record_id,
  module: i.module,
  title: i.title,
  summary: i.summary ?? undefined,
  link: i.link,
  requester_id: i.requester_employee_id ?? '',
  requester: ref(i.requester_ref),
  step_no: i.step_no,
  total_steps: i.total_steps,
  status: 'pending',
  created_at: i.created_at,
  meta: { ...(i.context ?? {}) },
});

const fromInstance = (i: BeInstance): ApprovalItem => {
  const u = me();
  const decidedBy = i.decided_by_employee_id ?? (i.decided_by_user_id === u?.id ? u?.employee_id : i.decided_by_user_id) ?? undefined;
  return {
    id: i.id,
    entity_type: i.key,
    entity_id: i.record_id,
    module: i.module,
    title: i.title,
    summary: i.summary ?? undefined,
    link: i.link,
    requester_id: i.requester_employee_id ?? '',
    requester: ref(i.requester),
    step_no: i.step_no,
    total_steps: i.total_steps,
    status: i.status,
    decision_comment: i.decision_comment ?? undefined,
    decided_by: decidedBy ?? undefined,
    decided_at: i.decided_at ?? undefined,
    created_at: i.created_at,
    meta: { ...(i.context ?? {}) },
  };
};

const inbox = async () => (await get<{ items: BeInboxItem[] }>('/app/approvals')).items;

async function decide(id: string, decision: 'approve' | 'reject', comment?: string): Promise<ApprovalItem> {
  const [kind, recordId] = id.includes(':') ? id.split(':') : [undefined, id];
  const res = await post<{ already_actioned: boolean; status: string; instance?: BeInstance }>(`/app/approvals/${recordId}/decide`, {
    decision,
    comment: comment || undefined,
    kind,
  });
  if (res.already_actioned) apiError('ALREADY_DECIDED', `This request was already ${res.status}.`);
  return res.instance ? fromInstance({ ...res.instance, module: res.instance.module ?? '', title: res.instance.title ?? '', link: res.instance.link ?? '', step_no: 1, total_steps: 1 }) : ({ id, status: res.status } as ApprovalItem);
}

export const beApprovals = {
  mine: async (status: string): Promise<Paginated<ApprovalItem>> => {
    if (status === 'pending') {
      const items = (await inbox()).map(fromInbox);
      return { items, total: items.length, page: 1, page_size: items.length || 1 };
    }
    const page = await get<Paginated<BeInstance>>('/approvals/mine', { status: 'all', page_size: 200 });
    return { ...page, items: page.items.map(fromInstance) };
  },
  requested: async (): Promise<Paginated<ApprovalItem>> => {
    const page = await get<Paginated<BeInstance>>('/approvals/requested', { page_size: 200 });
    return { ...page, items: page.items.map(fromInstance) };
  },
  get: async (id: string): Promise<ApprovalItem> => {
    if (id.includes(':')) {
      const hit = (await inbox()).find((i) => inboxId(i) === id);
      if (!hit) apiError('ALREADY_DECIDED', 'This item is no longer pending.');
      return fromInbox(hit);
    }
    return fromInstance(await get<BeInstance>(`/approvals/${id}`));
  },
  approve: (id: string, comment?: string) => decide(id, 'approve', comment),
  reject: (id: string, comment: string) => decide(id, 'reject', comment),
};

/* ================================================================================================ */
/* Help desk tickets & complaint cases (one ticket engine)                                           */
/* ================================================================================================ */
const ALL_STATES = 'open,reopened,assigned,in_progress,awaiting_info,resolved,closed,cancelled';

interface BeTicket {
  id: string;
  ticket_no: string;
  kind: 'it' | 'hr' | 'general' | 'complaint' | 'feedback';
  category_code: string;
  subcategory_code?: string | null;
  subject: string;
  description: string;
  priority: Ticket['priority'];
  status: string;
  assigned_team: string;
  assigned_to: string | null;
  assignee?: BeRef | null;
  hr_private: boolean;
  confidentiality?: 'normal' | 'confidential';
  anonymous?: boolean;
  requester_id: string | null;
  requester?: { name: string; employee_code?: string; department_id?: string; designation_id?: string } | null;
  attachments?: { filename: string; size: number }[];
  due_at: string;
  created_at: string;
  updated_at: string;
  resolved_at?: string | null;
  closed_at?: string | null;
  resolution_note?: string | null;
  view: 'agent' | 'requester';
  is_requester?: boolean;
}
interface BeEvent {
  id: string;
  event_type: string;
  old_value?: unknown;
  new_value?: unknown;
  actor_id: string | null;
  actor_name?: string;
  assignee_name?: string;
  comment?: string | null;
  file_ref?: string | null;
  visibility: 'public' | 'internal';
  timestamp: string;
}

const team = (code?: string | null): 'IT' | 'HR' => (code?.toLowerCase().startsWith('hr') ? 'HR' : 'IT');

const ticketStatus = (t: Pick<BeTicket, 'status' | 'assigned_to'>): TicketStatus =>
  t.status === 'cancelled' ? 'closed' : t.status === 'reopened' ? (t.assigned_to ? 'assigned' : 'open') : (t.status as TicketStatus);

const asText = (v: unknown) => (v === null || v === undefined ? null : typeof v === 'object' ? JSON.stringify(v) : String(v));

function ticketEvent(e: BeEvent): TicketEvent {
  const base = { id: e.id, actor_id: e.actor_id ?? '', actor_name: e.actor_name ?? 'System', comment: e.comment ?? undefined, file_ref: e.file_ref ?? null, visibility: e.visibility, timestamp: e.timestamp };
  if (e.event_type === 'assigned') {
    const nv = (e.new_value ?? {}) as { team?: string; assigned_to?: string | null };
    const ov = (e.old_value ?? {}) as { team?: string };
    if (!nv.assigned_to && nv.team && nv.team !== ov.team) return { ...base, event_type: 'team_changed', old_value: team(ov.team), new_value: team(nv.team) };
    return { ...base, event_type: 'assigned', old_value: null, new_value: e.assignee_name ?? 'an agent' };
  }
  if (e.event_type === 'status_changed') {
    const to = ticketStatus({ status: String(e.new_value), assigned_to: null });
    const from = e.old_value ? ticketStatus({ status: String(e.old_value), assigned_to: null }) : null;
    return { ...base, event_type: to === 'awaiting_info' ? 'info_requested' : 'status_changed', old_value: from, new_value: to };
  }
  if (e.event_type === 'created' || e.event_type === 'comment' || e.event_type === 'reopened')
    return { ...base, event_type: e.event_type, old_value: asText(e.old_value), new_value: asText(e.new_value) };
  return { ...base, event_type: 'comment', comment: e.comment ?? e.event_type.replace(/_/g, ' ') };
}

async function toTicket(t: BeTicket, events: BeEvent[] = []): Promise<Ticket> {
  const u = me();
  const isReq = t.is_requester ?? (t.view === 'requester' || (!!t.requester_id && t.requester_id === u?.employee_id));
  return {
    id: t.id,
    ticket_no: t.ticket_no,
    requester_id: t.requester_id ?? '',
    requester: await briefRef(t.requester_id, t.requester),
    category: t.kind === 'hr' ? 'HR' : 'IT',
    subcategory: t.subcategory_code ?? '',
    subject: t.subject,
    description: t.description,
    priority: t.priority,
    status: ticketStatus(t),
    assigned_team: team(t.assigned_team),
    assigned_to: t.assigned_to,
    assignee: ref(t.assignee),
    hr_private: !!t.hr_private,
    attachment: t.attachments?.[0] ? { name: t.attachments[0].filename, size: t.attachments[0].size } : null,
    due_at: t.due_at,
    created_at: t.created_at,
    updated_at: t.updated_at ?? t.created_at,
    resolved_at: t.resolved_at ?? null,
    closed_at: t.closed_at ?? null,
    events: events.map(ticketEvent),
    can_act: t.view === 'agent',
    is_requester: isReq,
  };
}

/** Frontend ticket list filters applied to mapped items. */
function ticketFilter(items: Ticket[], p: Params, queue: boolean) {
  const st = p.status as string | undefined;
  return items
    .filter((t) => (!st && !queue) || st === 'all' ? true : st === 'active' || (!st && queue) ? !['resolved', 'closed'].includes(t.status) : t.status === st)
    .filter((t) => !p.team || t.assigned_team === p.team)
    .filter((t) => p.assigned !== 'me' || t.assigned_to === me()?.id)
    .filter((t) => p.assigned !== 'unassigned' || !t.assigned_to)
    .filter((t) => !p.priority || t.priority === p.priority)
    .filter((t) => match(p.q, t.subject, t.ticket_no, t.subcategory, t.requester?.name));
}

const HD = '/assistance-requests';
const PRIORITY_RANK: Record<string, number> = { urgent: 0, high: 1, medium: 2, low: 3 };

async function loadTicket(id: string): Promise<Ticket> {
  const [t, events] = await Promise.all([get<BeTicket>(`${HD}/${id}`), get<BeEvent[]>(`${HD}/${id}/timeline`)]);
  return toTicket(t, events);
}

export const beHelpdesk = {
  create: async (b: TicketCreate) =>
    toTicket(await post<BeTicket>(HD, { category_code: b.category, subcategory_code: b.subcategory, subject: b.subject, description: b.description, priority: b.priority, hr_private: b.category === 'HR' && (!!b.hr_private || b.subcategory === 'Personal / confidential') })),
  mine: async (p: Params) => {
    const page = await get<Paginated<BeTicket>>(`${HD}/mine`, { page_size: 200 });
    const items = ticketFilter(await Promise.all(page.items.map((t) => toTicket(t))), p, false).sort((a, b) => b.updated_at.localeCompare(a.updated_at));
    return localPage(items, p);
  },
  queue: async (p: Params) => {
    const page = await get<Paginated<BeTicket> & { teams?: string[] }>(`${HD}/queue`, { page_size: 200, status: ALL_STATES });
    const items = ticketFilter(await Promise.all(page.items.map((t) => toTicket(t))), p, true).sort(
      (a, b) => (PRIORITY_RANK[a.priority] ?? 9) - (PRIORITY_RANK[b.priority] ?? 9) || a.created_at.localeCompare(b.created_at),
    );
    const teams = Array.from(new Set((page.teams ?? []).filter((c) => ['it', 'hr'].includes(c)).map(team)));
    return { ...localPage(items, p), teams };
  },
  agents: (t: 'IT' | 'HR') => get<BeRef[]>(`${HD}/agents`, { team: t.toLowerCase() }).then((rows) => rows.map((r) => ref(r)!)),
  get: loadTicket,
  assign: async (id: string, body: { assigned_to?: string | null; team?: 'IT' | 'HR' }) => {
    const payload: Record<string, unknown> = {};
    if (body.team) payload.team_code = body.team.toLowerCase();
    if (body.assigned_to && body.assigned_to !== 'me') payload.assigned_to = body.assigned_to;
    await post(`${HD}/${id}/assign`, payload);
    return loadTicket(id);
  },
  comment: async (id: string, body: { message: string; visibility: 'public' | 'internal' }) => {
    await post(`${HD}/${id}/comments`, body);
    return loadTicket(id);
  },
  status: async (id: string, body: { status: string; note?: string }) => {
    const cur = await get<BeTicket>(`${HD}/${id}`);
    let status = body.status;
    if (cur.view === 'agent' && status === 'in_progress' && !cur.assigned_to) await post(`${HD}/${id}/assign`, {});
    if (status === 'closed' && cur.status !== 'resolved' && (cur.is_requester || cur.view === 'requester')) status = 'cancelled';
    const fresh = cur.view === 'agent' && body.status === 'in_progress' && !cur.assigned_to ? await get<BeTicket>(`${HD}/${id}`) : cur;
    if (fresh.status !== status) await patch(`${HD}/${id}/status`, { status, note: body.note });
    return loadTicket(id);
  },
  reopen: async (id: string, reason: string) => {
    await post(`${HD}/${id}/reopen`, { reason });
    return loadTicket(id);
  },
};

/* ---------------- Complaint & feedback cases ---------------- */
const caseStatus = (t: Pick<BeTicket, 'status' | 'assigned_to'>): CaseStatus => {
  switch (t.status) {
    case 'open':
    case 'reopened':
      return t.assigned_to ? 'under_review' : 'submitted';
    case 'assigned':
    case 'in_progress':
      return 'under_review';
    case 'awaiting_info':
      return 'awaiting_info';
    case 'resolved':
      return 'action_taken';
    default:
      return 'closed';
  }
};

function caseAction(e: BeEvent, anonymous: boolean): CaseAction | null {
  const actor = e.actor_name ?? (anonymous ? 'Submitter (anonymous)' : 'System');
  const visibility = e.visibility === 'internal' ? 'internal' : 'submitter';
  const base = { id: e.id, actor_name: actor, visibility, timestamp: e.timestamp, note: e.comment ?? undefined } as const;
  if (e.event_type === 'created') return { ...base, action: 'submitted' };
  if (e.event_type === 'assigned') return { ...base, action: 'assigned', note: e.assignee_name ? `Assigned to ${e.assignee_name}` : e.comment ?? undefined };
  if (e.event_type === 'comment') return { ...base, action: e.visibility === 'internal' ? 'note' : 'response' };
  if (e.event_type === 'status_changed') {
    const to = String(e.new_value);
    if (to === 'awaiting_info') return { ...base, action: 'info_requested' };
    if (to === 'closed' || to === 'cancelled') return { ...base, action: 'closed' };
    return { ...base, action: 'status_changed', note: e.comment ?? `Status: ${caseStatus({ status: to, assigned_to: 'x' }).replace(/_/g, ' ')}` };
  }
  if (e.event_type === 'reopened') return { ...base, action: 'status_changed', note: e.comment ?? 'Reopened' };
  return null;
}

async function toCase(t: BeTicket, events: BeEvent[] = []): Promise<EmployeeCase> {
  const u = me();
  const mine = t.is_requester ?? t.view === 'requester';
  const reviewer = t.view === 'agent';
  const code = t.category_code?.toUpperCase();
  const submitter =
    t.anonymous ? (mine && u ? { id: u.employee_id, employee_code: '', name: `${u.name} (anonymous)`, photo_url: null } : null) : await briefRef(t.requester_id, t.requester);
  return {
    id: t.id,
    case_no: t.ticket_no,
    type: code === 'SUGGESTION' ? 'suggestion' : t.kind === 'feedback' ? 'feedback' : 'complaint',
    category: t.subcategory_code ?? t.category_code,
    subject: t.subject,
    description: t.description,
    confidentiality: t.anonymous ? 'anonymous' : t.confidentiality ?? 'normal',
    submitter,
    is_mine: !!mine,
    status: caseStatus(t),
    assigned_to: reviewer ? t.assigned_to : null,
    assignee: reviewer ? ref(t.assignee) : null,
    outcome_note: t.resolution_note ?? null,
    created_at: t.created_at,
    updated_at: t.updated_at ?? t.created_at,
    closed_at: t.closed_at ?? null,
    actions: events.map((e) => caseAction(e, !!t.anonymous)).filter((a): a is CaseAction => !!a),
  };
}

const EC = '/employee-cases';
async function loadCase(id: string) {
  const [t, events] = await Promise.all([get<BeTicket>(`${EC}/${id}`), get<BeEvent[]>(`${EC}/${id}/timeline`)]);
  return toCase(t, events);
}

export const beCases = {
  create: async (b: { type: string; category: string; subject: string; description: string; confidentiality: string }) =>
    toCase(
      await post<BeTicket>(EC, {
        category_code: b.type.toUpperCase(),
        subcategory_code: b.category,
        subject: b.subject,
        description: b.description,
        confidentiality: b.confidentiality === 'confidential' ? 'confidential' : 'normal',
        anonymous: b.confidentiality === 'anonymous',
      }),
    ),
  mine: async () => {
    const page = await get<Paginated<BeTicket>>(`${EC}/mine`, { page_size: 100 });
    const items = (await Promise.all(page.items.map((t) => toCase(t)))).sort((a, b) => b.updated_at.localeCompare(a.updated_at));
    return { ...page, items };
  },
  queue: async (p: Params) => {
    const page = await get<Paginated<BeTicket>>(`${EC}/queue`, { page_size: 200, status: ALL_STATES });
    const st = p.status as string | undefined;
    const items = (await Promise.all(page.items.map((t) => toCase(t))))
      .filter((k) => (st === 'all' ? true : !st || st === 'open' ? k.status !== 'closed' : k.status === st))
      .filter((k) => !p.type || k.type === p.type)
      .filter((k) => !p.confidentiality || k.confidentiality === p.confidentiality)
      .filter((k) => p.assigned !== 'me' || k.assigned_to === me()?.id)
      .filter((k) => p.assigned !== 'unassigned' || !k.assigned_to)
      .filter((k) => match(p.q, k.subject, k.case_no, k.category))
      .sort((a, b) => b.updated_at.localeCompare(a.updated_at));
    return { ...localPage(items, p), restricted_hidden: false };
  },
  reviewers: () => get<(BeRef & { senior: boolean })[]>(`${EC}/reviewers`).then((rows) => rows.map((r) => ({ ...ref(r)!, senior: r.senior }))),
  get: loadCase,
  assign: async (id: string, assigned_to: string) => {
    await post(`${EC}/${id}/assign`, assigned_to === 'me' ? {} : { assigned_to });
    return loadCase(id);
  },
  action: async (id: string, b: { action?: string; note: string; status?: string; visibility?: string }) => {
    const cur = await get<BeTicket>(`${EC}/${id}`);
    const reviewer = cur.view === 'agent';
    const setStatus = (status: string, note?: string) => patch(`${EC}/${id}/status`, { status, note });
    if (!reviewer) {
      await post(`${EC}/${id}/actions`, { message: b.note, visibility: 'public' });
      return loadCase(id);
    }
    if (b.action === 'status_changed' && b.status === 'action_taken') await setStatus('resolved', b.note);
    else if (b.action === 'status_changed' && b.status === 'under_review') {
      if (!['assigned', 'in_progress'].includes(cur.status)) await setStatus('in_progress', b.note);
      else await post(`${EC}/${id}/actions`, { message: b.note, visibility: b.visibility === 'submitter' ? 'public' : 'internal' });
    } else {
      await post(`${EC}/${id}/actions`, { message: b.note, visibility: b.action === 'note' ? 'internal' : 'public' });
      if (b.action === 'info_requested' && cur.status !== 'awaiting_info') await setStatus('awaiting_info');
      else if (['open', 'reopened'].includes(cur.status)) await setStatus('in_progress');
    }
    return loadCase(id);
  },
  close: async (id: string, b: { outcome_note: string; share_with_submitter: boolean }) => toCase(await patch<BeTicket>(`${EC}/${id}/close`, { action_note: b.outcome_note })),
};

/* ================================================================================================ */
/* Separation                                                                                         */
/* ================================================================================================ */
interface BeStep {
  order: number;
  name?: string;
  approver_type?: string;
  status: string;
  decision?: 'approve' | 'reject' | null;
  comment?: string | null;
  decided_at?: string | null;
  decided_by_name?: string | null;
}
interface BeSeparation {
  id: string;
  sep_no?: string;
  employee_id: string;
  employee?: BeRef | null;
  initiated_by: string;
  initiated_by_name?: string | null;
  separation_type: Separation['separation_type'];
  reason_category: string;
  reason?: string | null;
  submitted_at: string;
  resignation_date: string;
  notice_period_days?: number;
  earliest_lwd?: string | null;
  proposed_lwd: string;
  confirmed_lwd: string | null;
  status: string;
  approval?: { step_no: number; total_steps: number; steps: BeStep[] } | null;
  exit?: {
    handover_status?: string;
    exit_interview?: { conducted_on: string; interviewer?: string; primary_reason?: string; would_rejoin?: boolean | null; would_rejoin_choice?: string | null; rating?: number; feedback?: string } | null;
    document_refs?: ({ filename?: string } | string)[];
    separation_date?: string | null;
  };
  access_revoke_at?: string | null;
  clearance?: { total: number; done: number };
  events?: { id: string; title: string; note?: string | null; actor_name: string; timestamp: string }[];
  created_at: string;
  approved_at?: string | null;
  completed_at?: string | null;
}

function sepStatus(s: BeSeparation): SeparationStatus {
  if (s.status === 'submitted') {
    const steps = s.approval?.steps ?? [];
    const cur = steps[(s.approval?.step_no ?? 1) - 1];
    return cur && cur.approver_type !== 'hr' && cur.approver_type !== 'role' && steps.length > 1 ? 'pending_manager' : 'pending_hr';
  }
  if (s.status === 'rejected') return 'rejected' as SeparationStatus; // shown as-is by the status chip
  return s.status as SeparationStatus;
}

const HANDOVER: Record<string, ExitRecord['handover_status']> = { pending: 'not_started', in_progress: 'in_progress', completed: 'completed', not_required: 'completed' };

function toSeparation(s: BeSeparation): Separation {
  const steps = s.approval?.steps ?? [];
  const mgr = steps.length > 1 ? steps[0] : undefined;
  const hrStep = steps.find((x) => x.approver_type === 'hr') ?? (steps.length > 1 ? steps[steps.length - 1] : steps[0]);
  const ei = s.exit?.exit_interview;
  const notice = s.notice_period_days ?? 30;
  return {
    id: s.id,
    sep_no: s.sep_no ?? `SEP-${s.id.slice(-6).toUpperCase()}`,
    employee_id: s.employee_id,
    employee: ref(s.employee),
    initiated_by: s.initiated_by,
    initiated_by_name: s.initiated_by_name ?? '—',
    separation_type: s.separation_type,
    reason_category: s.reason_category,
    reason: s.reason ?? '',
    submitted_at: iso(s.submitted_at),
    notice_period_days: notice,
    earliest_lwd: s.earliest_lwd ?? s.proposed_lwd,
    proposed_lwd: s.proposed_lwd,
    early_release_requested: !!s.earliest_lwd && s.proposed_lwd < s.earliest_lwd,
    confirmed_lwd: s.status === 'submitted' ? null : s.confirmed_lwd,
    status: sepStatus(s),
    manager_comment: mgr?.comment ?? null,
    manager_recommendation: mgr?.decision ? (mgr.decision === 'approve' ? 'supported' : 'not_supported') : null,
    hr_comment: hrStep && hrStep !== mgr ? hrStep.comment ?? null : null,
    exit_record: {
      handover_status: HANDOVER[s.exit?.handover_status ?? 'pending'] ?? 'not_started',
      exit_interview: ei
        ? {
            conducted_on: ei.conducted_on,
            interviewer_name: ei.interviewer,
            primary_reason: ei.primary_reason ?? '',
            would_rejoin: (ei.would_rejoin_choice as 'yes' | 'no' | 'maybe') ?? (ei.would_rejoin === true ? 'yes' : ei.would_rejoin === false ? 'no' : 'maybe'),
            rating: ei.rating ?? 0,
            comments: ei.feedback,
          }
        : null,
      document_refs: (s.exit?.document_refs ?? []).map((d) => (typeof d === 'string' ? d : d.filename ?? '')).filter(Boolean),
      separation_date: s.exit?.separation_date ?? null,
    },
    access_revocation_at: s.access_revoke_at ?? null,
    fnf_status: s.status === 'completed' ? 'initiated' : 'not_started',
    clearance: s.clearance,
    events: (s.events ?? []).map((e) => ({ id: e.id, title: e.title, note: e.note ?? undefined, actor_name: e.actor_name, timestamp: e.timestamp })),
    created_at: iso(s.created_at),
    updated_at: iso(s.completed_at ?? s.approved_at ?? s.created_at),
  };
}

interface BeTask {
  id: string;
  separation_id: string;
  employee?: BeRef | null;
  department: string;
  title: string;
  owner_id: string | null;
  owner_user_ids?: string[];
  owner?: BeRef | null;
  due_date: string;
  status: ClearanceTask['status'];
  remarks?: string | null;
  completed_at?: string | null;
  created_at: string;
}
function toTask(t: BeTask): ClearanceTask {
  const u = me();
  const mineTask = !!u && (t.owner_user_ids ?? []).includes(u.id);
  return {
    id: t.id,
    separation_id: t.separation_id,
    employee: ref(t.employee),
    department: t.department as ClearanceTask['department'],
    title: t.title,
    // the UI compares the owner with the signed-in employee: any listed owner (user or role holder) may act
    owner_id: mineTask ? u!.employee_id : t.owner?.employee_id ?? t.owner_id ?? '',
    owner: ref(t.owner),
    due_date: t.due_date,
    status: t.status,
    remarks: t.remarks ?? null,
    completed_at: t.completed_at ?? null,
    created_at: iso(t.created_at),
  };
}

export const beSeparation = {
  mine: async (): Promise<MySeparationResponse> => {
    const [list, emp] = await Promise.all([
      get<BeSeparation[]>('/separations/mine'),
      get<BeEmployee & { employment: { notice_days?: number } }>('/employees/me').catch(() => null),
    ]);
    const all = list.map(toSeparation);
    const current = all.find((s) => !['withdrawn', 'completed', 'rejected'].includes(s.status)) ?? null;
    const notice = Number(emp?.employment?.notice_days ?? emp?.employment?.notice_period_days ?? 30);
    const d = new Date();
    d.setDate(d.getDate() + notice);
    return {
      current,
      history: all.filter((s) => s !== current),
      notice_period_days: notice,
      earliest_lwd: d.toISOString().slice(0, 10),
      employee_status: emp?.lifecycle_state === 'confirmed' ? 'active' : emp?.lifecycle_state === 'on_notice' ? 'notice' : emp?.lifecycle_state ?? 'active',
    };
  },
  list: async (p: Params): Promise<Paginated<Separation>> => {
    const st = p.status as string | undefined;
    const status = !st || st === 'active' ? 'submitted,approved' : st === 'all' ? undefined : st.startsWith('pending') ? 'submitted' : st;
    const page = await get<Paginated<BeSeparation>>('/separations', { status, page_size: 200 });
    const items = page.items
      .map(toSeparation)
      .filter((s) => !st || !st.startsWith('pending') || s.status === st)
      .filter((s) => match(p.q, s.employee?.name, s.sep_no, s.employee?.employee_code))
      .sort((a, b) => b.updated_at.localeCompare(a.updated_at));
    return localPage(items, p);
  },
  get: async (id: string) => toSeparation(await get<BeSeparation>(`/separations/${id}`)),
  create: async (b: { reason_category: string; reason: string; proposed_lwd: string; early_release_requested?: boolean; employee_id?: string; separation_type?: string }) =>
    toSeparation(await post<BeSeparation>('/separations', { employee_id: b.employee_id, separation_type: b.separation_type ?? 'resignation', reason_category: b.reason_category, reason: b.reason, proposed_lwd: b.proposed_lwd })),
  withdraw: async (id: string, reason: string) => toSeparation(await post<BeSeparation>(`/separations/${id}/withdraw`, { reason })),
  approve: async (id: string, b: { confirmed_lwd: string; comment?: string; access_revocation_at?: string }) =>
    toSeparation(await post<BeSeparation>(`/separations/${id}/approve`, { approve: true, comment: b.comment, confirmed_lwd: b.confirmed_lwd, access_revoke_at: b.access_revocation_at })),
  tasks: async (id: string) => (await get<BeTask[]>(`/separations/${id}/clearance-tasks`)).map(toTask).sort((a, b) => a.due_date.localeCompare(b.due_date)),
  createTasks: async (id: string, b: { template: true } | { department: string; title: string; owner_id: string; due_date: string }) => {
    if ('template' in b) return (await post<BeTask[]>(`/separations/${id}/clearance-tasks`, { template: true })).map(toTask);
    await post(`/separations/${id}/clearance-tasks`, { department: b.department, title: b.title, owner_employee_id: b.owner_id, due_date: b.due_date });
    return (await get<BeTask[]>(`/separations/${id}/clearance-tasks`)).map(toTask);
  },
  updateTask: async (taskId: string, b: { status?: string; remarks?: string; owner_id?: string; due_date?: string }) =>
    toTask(await patch<BeTask>(`/clearance-tasks/${taskId}`, { status: b.status, remarks: b.remarks, owner_employee_id: b.owner_id, due_date: b.due_date })),
  myTasks: async () => (await get<BeTask[]>('/clearance-tasks/mine', { status: 'pending,in_progress,completed' })).map(toTask),
  exitRecord: async (id: string, b: Partial<ExitRecord>) => toSeparation(await put<BeSeparation>(`/separations/${id}/exit-record`, b)),
  complete: async (id: string) => toSeparation(await post<BeSeparation>(`/separations/${id}/complete`, {})),
};

/* ================================================================================================ */
/* Announcements, directory, birthdays                                                               */
/* ================================================================================================ */
interface BeAnnouncement {
  id: string;
  title: string;
  body: string;
  category?: Announcement['category'];
  priority?: string;
  audience: { type: 'all' | 'facility' | 'department'; ids: string[] };
  pinned?: boolean;
  author_name?: string;
  publish_at?: string | null;
  published_at?: string | null;
  expires_at?: string | null;
  created_at?: string;
}

/** Older records (and the demo mock) use urgent / important / normal. */
export function normalisePriority(p?: string | null): Announcement['priority'] {
  if (p === 'high' || p === 'urgent') return 'high';
  if (p === 'medium' || p === 'important') return 'medium';
  return 'low';
}

async function toAnnouncement(a: BeAnnouncement): Promise<Announcement> {
  const { fac, dept } = await orgDictionaries();
  const id0 = a.audience?.ids?.[0] ?? null;
  const d = a.audience?.type === 'department' && id0 ? dept.get(id0) : undefined;
  const label =
    a.audience?.type === 'facility'
      ? (id0 && fac.get(id0)?.name) || 'Facility'
      : a.audience?.type === 'department'
        ? (a.audience.ids?.length ?? 0) > 1
          ? a.audience.ids.map((i) => dept.get(i)?.name ?? 'Department').join(', ')
          : `${d?.name ?? 'Department'}${d ? ` · ${fac.get(d.facility_id)?.code ?? ''}` : ''}`
        : 'Everyone';
  return {
    id: a.id,
    title: a.title,
    body: a.body,
    category: a.category ?? 'general',
    priority: normalisePriority(a.priority),
    audience: { type: a.audience?.type ?? 'all', facility_id: a.audience?.type === 'facility' ? id0 : d?.facility_id ?? null, department_id: a.audience?.type === 'department' ? id0 : null },
    audience_label: label,
    pinned: !!a.pinned,
    author_name: a.author_name ?? '—',
    published_at: a.published_at ?? a.publish_at ?? a.created_at ?? '',
    expires_at: a.expires_at ?? null,
  };
}

const canManageAnnouncements = () => {
  const perms = me()?.permissions ?? [];
  return perms.includes('*') || perms.includes('announcements.manage');
};

export const beAnnouncements = {
  list: async (p: Params) => {
    const manage = canManageAnnouncements();
    const rows = manage && p.all === 'true' ? (await get<Paginated<BeAnnouncement>>('/announcements/manage', { page_size: 200 })).items : await get<BeAnnouncement[]>('/announcements');
    const items = (await Promise.all(rows.map(toAnnouncement)))
      .filter((a) => !p.category || a.category === p.category)
      .filter((a) => match(p.q, a.title, a.body))
      .sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.published_at.localeCompare(a.published_at));
    return { ...localPage(items, p), can_manage: manage };
  },
  get: async (id: string) => toAnnouncement(await get<BeAnnouncement>(`/announcements/${id}`)),
  create: async (b: Omit<Announcement, 'id' | 'author_name' | 'published_at' | 'audience_label'>) => {
    const ids = b.audience.type === 'facility' ? [b.audience.facility_id] : b.audience.type === 'department' ? [b.audience.department_id] : [];
    const exp = b.expires_at ? (b.expires_at.length === 10 ? `${b.expires_at}T23:59:59Z` : b.expires_at) : null;
    const a = await post<BeAnnouncement>('/announcements', { title: b.title, body: b.body, category: b.category, priority: b.priority, pinned: b.pinned, expires_at: exp, audience: { type: b.audience.type, ids: ids.filter(Boolean) } });
    return toAnnouncement(await post<BeAnnouncement>(`/announcements/${a.id}/publish`));
  },
};

export async function beDirectory(p: Params): Promise<Paginated<DirectoryEntry>> {
  const page = await get<Paginated<{ id: string; identity: { first_name: string; last_name?: string }; employment: { department_id?: string; designation_id?: string; facility_id?: string }; contact?: { official_email?: string; official_phone?: string } }>>(
    '/employees/directory',
    { q: p.q, department_id: p.department_id, facility_id: p.facility_id, page: p.page, page_size: p.page_size },
  );
  const { dept, desig, fac } = await orgDictionaries();
  return {
    ...page,
    items: page.items.map((e) => ({
      id: e.id,
      name: [e.identity?.first_name, e.identity?.last_name].filter(Boolean).join(' '),
      designation: (e.employment?.designation_id && desig.get(e.employment.designation_id)?.name) || null,
      department: (e.employment?.department_id && dept.get(e.employment.department_id)?.name) || null,
      facility: (e.employment?.facility_id && fac.get(e.employment.facility_id)?.name) || null,
      official_email: e.contact?.official_email ?? '',
      official_phone: e.contact?.official_phone ?? '',
    })),
  };
}

interface BeBirthdayPref {
  opt_out: boolean;
  visibility: 'all' | 'department' | 'manager' | 'none';
  notify_me?: boolean;
}
const fromPref = (p: BeBirthdayPref): BirthdayPreference => ({
  visibility: p.opt_out || p.visibility === 'none' ? 'hidden' : p.visibility === 'all' ? 'everyone' : 'department',
  notify_me: p.notify_me ?? true,
});

export const beBirthdays = {
  list: () => get<BirthdaysResponse>('/birthdays'),
  pref: async () => fromPref(await get<BeBirthdayPref>('/employees/me/birthday-preference')),
  savePref: async (b: Partial<BirthdayPreference>) => {
    const body: Record<string, unknown> = {};
    if (b.visibility) Object.assign(body, b.visibility === 'hidden' ? { opt_out: true, visibility: 'none' } : { opt_out: false, visibility: b.visibility === 'everyone' ? 'all' : 'department' });
    if (typeof b.notify_me === 'boolean') body.notify_me = b.notify_me;
    return fromPref(await patch<BeBirthdayPref>('/employees/me/birthday-preference', body));
  },
};

/* ================================================================================================ */
/* Account & security, My Requests                                                                    */
/* ================================================================================================ */
export const beSettings = {
  me: async () => {
    const m = await get<{ email: string; mfa_enabled?: boolean; employee?: { name?: string } | null }>('/auth/me');
    return { mfa_enabled: !!m.mfa_enabled, email: m.email, name: m.employee?.name ?? m.email };
  },
  toggleMfa: async (enabled: boolean, password?: string) => {
    await post('/auth/mfa', { enable: enabled, method: 'email', password: password ?? '' });
    return { mfa_enabled: enabled };
  },
  devices: () => get<DeviceSession[]>('/me/devices'),
  revokeDevice: (id: string) => del(`/me/devices/${id}`),
  revokeOthers: () => post<{ revoked: number }>('/me/devices/revoke-others'),
  prefs: () => get<NotificationPrefs>('/me/notification-preferences'),
  savePrefs: (b: NotificationPrefs) => put<NotificationPrefs>('/me/notification-preferences', b),
};

interface BeRequest extends Omit<MyRequestItem, 'status'> {
  status: string;
}
const requestStatus = (r: BeRequest) =>
  r.kind === 'helpdesk'
    ? ticketStatus({ status: r.status, assigned_to: null })
    : r.kind === 'case'
      ? caseStatus({ status: r.status, assigned_to: null })
      : r.status === 'submitted'
        ? 'pending'
        : r.status;

export async function beMyRequests(p: Params): Promise<Paginated<MyRequestItem>> {
  const page = await get<Paginated<BeRequest>>('/app/requests', p);
  return { ...page, items: page.items.map((r) => ({ ...r, status: requestStatus(r) })) };
}
