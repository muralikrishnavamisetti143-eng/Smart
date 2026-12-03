/** Mock API handlers for module: recruitment (+ public job portal). Registered once by src/lib/mock/handlers/index.ts. */
import { mock, MockError, paginate, textMatch, notFound, badRequest, forbidden, type MockRequest } from '@/lib/mock/adapter';
import { db, newId, nowIso } from '@/lib/mock/db';
import { audit, col, createApproval, cancelApprovalsFor, ctx, decideApproval, empById, empRef, notify, notifyRole, onApprovalDecision, provisionLogin, type Ctx, type Emp } from '@/lib/mock/shared';
import {
  CONSENT_VERSION,
  DEFAULT_DOCS,
  DEFAULT_TASKS,
  SANCTIONED_HEADCOUNT,
  seedApplications,
  seedCandidates,
  seedInterviews,
  seedJobs,
  seedOffers,
  seedOnboarding,
  seedRequisitions,
  seedTasks,
  seedTemplates,
  type AppRow,
  type CandRow,
  type IntRow,
  type JobRow,
  type OfferRow,
  type OnbRow,
  type ReqRow,
  type TaskRow,
} from './mockSeed';
import { STAGES, type Application, type GateItem, type HistoryEntry, type Interview, type JobPosting, type Offer, type Onboarding, type Requisition, type Stage } from './types';

/* ------------------------------------------------------------------ */
/* Collections                                                         */
/* ------------------------------------------------------------------ */

const rc = {
  reqs: () => db.collection<ReqRow>('rec_requisitions', seedRequisitions),
  jobs: () => db.collection<JobRow>('rec_jobs', seedJobs),
  cands: () => db.collection<CandRow>('rec_candidates', seedCandidates),
  apps: () => db.collection<AppRow>('rec_applications', seedApplications),
  ints: () => db.collection<IntRow>('rec_interviews', seedInterviews),
  offers: () => db.collection<OfferRow>('rec_offers', seedOffers),
  templates: () => db.collection<ReturnType<typeof seedTemplates>[number]>('rec_offer_templates', seedTemplates),
  onb: () => db.collection<OnbRow>('rec_onboarding', seedOnboarding),
  tasks: () => db.collection<TaskRow>('rec_onboarding_tasks', seedTasks),
};

const today = () => new Date().toISOString().slice(0, 10);
const deptOf = (id?: string | null) => col.departments().find((d: any) => d.id === id) as any;
const desigOf = (id?: string | null) => col.designations().find((d: any) => d.id === id) as any;
const facOf = (id?: string | null) => col.facilities().find((d: any) => d.id === id) as any;
const gradeOf = (id?: string | null) => col.grades().find((d: any) => d.id === id) as any;
const hist = (c: Ctx | null, action: string, note?: string | null): HistoryEntry => ({ id: newId('h'), at: nowIso(), by_name: c?.employee.full_name ?? 'System', action, note: note ?? null });

const isHr = (c: Ctx) => c.can(['recruitment.view', 'recruitment.manage']);
const seesConfidential = (c: Ctx) => c.can(['recruitment.manage', 'onboarding.verify_credentials']);

/* ------------------------------------------------------------------ */
/* Scope                                                               */
/* ------------------------------------------------------------------ */

function reqVisible(c: Ctx, r: ReqRow) {
  if (c.can('recruitment.view')) {
    if (c.scope === 'all') return true;
    if (c.scope === 'facility') return r.facility_id === c.employee.facility_id;
    if (c.scope === 'department') return r.department_id === c.employee.department_id;
    return true;
  }
  if (c.can(['recruitment.requisition.create', 'recruitment.approve_requisition'])) {
    return r.department_id === c.employee.department_id || r.requested_by === c.employee.id;
  }
  return false;
}

function jobReq(job: JobRow) {
  return rc.reqs().find((r) => r.id === job.requisition_id);
}

function appVisible(c: Ctx, a: AppRow) {
  const job = rc.jobs().find((j) => j.id === a.job_id);
  const req = job ? jobReq(job) : undefined;
  if (c.can('recruitment.view')) return req ? reqVisible(c, req) : true;
  // Hiring manager: own department's requisitions
  if (req && c.can('recruitment.requisition.create') && req.department_id === c.employee.department_id) return true;
  // Interviewer: only assigned candidates
  return rc.ints().some((i) => i.application_id === a.id && i.interviewer_ids.includes(c.employee.id));
}

function canManageApp(c: Ctx) {
  return c.can('recruitment.manage');
}

/* ------------------------------------------------------------------ */
/* Builders                                                            */
/* ------------------------------------------------------------------ */

function budgetFor(r: Pick<ReqRow, 'id' | 'department_id' | 'headcount'>) {
  const sanctioned = SANCTIONED_HEADCOUNT[r.department_id] ?? 0;
  const current = col.employees().filter((e) => e.department_id === r.department_id && !['exited', 'separated'].includes(e.status)).length;
  const in_pipeline = rc
    .reqs()
    .filter((o) => o.id !== r.id && o.department_id === r.department_id && ['submitted', 'under_review', 'approved', 'open'].includes(o.status))
    .reduce((s, o) => s + Math.max(0, o.headcount - o.filled_count), 0);
  return { sanctioned, current, in_pipeline, requested: r.headcount, over_budget: current + in_pipeline + r.headcount > sanctioned };
}

function buildReq(c: Ctx, r: ReqRow): Requisition {
  const d = deptOf(r.department_id);
  const g = desigOf(r.designation_id);
  const mine = r.requested_by === c.employee.id;
  const canCreate = c.can(['recruitment.requisition.create', 'recruitment.manage']);
  const approver = c.can('recruitment.approve_requisition') && !mine;
  return {
    ...r,
    facility_name: facOf(r.facility_id)?.name,
    department_name: d?.name,
    designation_name: g?.name,
    grade_code: gradeOf(r.grade_id)?.code ?? null,
    clinical: !!g?.clinical,
    budget: budgetFor(r),
    requested_by: empRef(r.requested_by),
    job_ids: rc.jobs().filter((j) => j.requisition_id === r.id).map((j) => j.id),
    can: {
      edit: canCreate && ['draft', 'rejected'].includes(r.status) && (mine || c.can('recruitment.manage')),
      submit: canCreate && ['draft', 'rejected'].includes(r.status) && (mine || c.can('recruitment.manage')),
      review: approver && r.status === 'submitted',
      approve: approver && ['submitted', 'under_review'].includes(r.status),
      publish: c.can('recruitment.manage') && ['approved', 'open'].includes(r.status),
      close: c.can('recruitment.manage') && ['approved', 'open', 'draft'].includes(r.status),
    },
  };
}

function stageCounts(jobId: string) {
  const counts = Object.fromEntries(STAGES.map((s) => [s, 0])) as Record<Stage, number>;
  rc.apps()
    .filter((a) => a.job_id === jobId && (a.status === 'active' || a.status === 'hired'))
    .forEach((a) => (counts[a.stage] += 1));
  return counts;
}

function buildJob(j: JobRow): JobPosting {
  const r = jobReq(j);
  return {
    ...j,
    req_no: r?.req_no,
    facility_id: r?.facility_id ?? 'fac_main',
    department_id: r?.department_id ?? '',
    department_name: deptOf(r?.department_id)?.name,
    employment_type: r?.employment_type ?? 'permanent',
    headcount: r?.headcount ?? 1,
    application_count: rc.apps().filter((a) => a.job_id === j.id).length,
    stage_counts: stageCounts(j.id),
  };
}

function buildApp(a: AppRow): Application {
  const cand = rc.cands().find((x) => x.id === a.candidate_id);
  const job = rc.jobs().find((j) => j.id === a.job_id);
  const ints = rc.ints().filter((i) => i.application_id === a.id && i.status !== 'cancelled');
  const pending = ints.filter((i) => i.status !== 'no_show').reduce((s, i) => s + i.interviewer_ids.filter((id) => !i.feedback.some((f) => f.interviewer_id === id)).length, 0);
  const offer = rc.offers().filter((o) => o.application_id === a.id && o.status !== 'superseded')[0];
  return {
    id: a.id,
    candidate_id: a.candidate_id,
    candidate: { id: cand?.id ?? '', name: cand?.name ?? 'Unknown', email: cand?.email, phone: cand?.phone, current_role: cand?.current_role, experience_years: cand?.experience_years, rating: cand?.rating },
    job_id: a.job_id,
    job_title: job?.title ?? '—',
    department_name: job ? deptOf(jobReq(job)?.department_id)?.name : undefined,
    stage: a.stage,
    status: a.status,
    source: a.source,
    submitted_at: a.submitted_at,
    stage_entered_at: a.stage_entered_at,
    version: a.version,
    flags: { duplicate: a.duplicate || !!cand?.duplicate_of, rehire: !!cand?.prior_employee_id },
    close_reason: a.close_reason,
    interviews_total: ints.length,
    feedback_pending: pending,
    offer_status: offer?.status ?? null,
    history: a.history,
  };
}

function buildInterview(c: Ctx | null, i: IntRow): Interview {
  const app = rc.apps().find((a) => a.id === i.application_id);
  const cand = rc.cands().find((x) => x.id === app?.candidate_id);
  const job = rc.jobs().find((j) => j.id === app?.job_id);
  const mine = !!c && i.interviewer_ids.includes(c.employee.id);
  // Interviewers see only their own feedback until HR consolidates.
  const feedback = c && !isHr(c) ? i.feedback.filter((f) => f.interviewer_id === c.employee.id) : i.feedback;
  const allScores = i.feedback.flatMap((f) => Object.values(f.scores));
  return {
    id: i.id,
    application_id: i.application_id,
    candidate_id: cand?.id ?? '',
    candidate_name: cand?.name ?? 'Unknown',
    job_title: job?.title ?? '—',
    round: i.round,
    interviewers: i.interviewer_ids.map((id) => empRef(id)).filter(Boolean) as Interview['interviewers'],
    scheduled_at: i.scheduled_at,
    duration_min: i.duration_min,
    mode: i.mode,
    location: i.location,
    meeting_link: i.meeting_link,
    status: i.status,
    feedback,
    feedback_pending: i.interviewer_ids.filter((id) => !i.feedback.some((f) => f.interviewer_id === id)).map((id) => empById(id)?.full_name ?? id),
    average_score: c && isHr(c) && allScores.length ? Math.round((allScores.reduce((s, n) => s + n, 0) / allScores.length) * 10) / 10 : null,
    my_feedback_due: mine && i.status !== 'cancelled' && !i.feedback.some((f) => f.interviewer_id === c!.employee.id),
    is_my_interview: mine,
  };
}

function mergeLetter(templateId: string, vars: Record<string, string>) {
  const t = rc.templates().find((x) => x.id === templateId);
  if (!t) notFound('Offer template');
  return t.body.replace(/\{\{(\w+)\}\}/g, (_, k: string) => vars[k] ?? '');
}

function offerVars(app: AppRow, input: { designation: string; ctc: string; joining_date: string; terms?: string }, c: Ctx) {
  const cand = rc.cands().find((x) => x.id === app.candidate_id);
  const job = rc.jobs().find((j) => j.id === app.job_id);
  const req = job ? jobReq(job) : undefined;
  const ctcNum = Number(input.ctc);
  return {
    candidate_name: cand?.name ?? '',
    designation: input.designation,
    department: deptOf(req?.department_id)?.name ?? '',
    facility: facOf(req?.facility_id)?.name ?? '',
    ctc: Number.isFinite(ctcNum) ? `INR ${new Intl.NumberFormat('en-IN').format(ctcNum)}` : input.ctc,
    joining_date: new Date(`${input.joining_date}T00:00:00Z`).toLocaleDateString('en-GB', { day: '2-digit', month: 'long', year: 'numeric' }),
    terms: input.terms ?? '',
    signatory: c.employee.full_name,
  };
}

function buildOffer(o: OfferRow): Offer {
  const app = rc.apps().find((a) => a.id === o.application_id);
  const cand = rc.cands().find((x) => x.id === app?.candidate_id);
  const job = rc.jobs().find((j) => j.id === app?.job_id);
  let letter = o.letter;
  if (!letter && app) {
    const t = rc.templates().find((x) => x.id === o.template_id);
    const req = job ? jobReq(job) : undefined;
    letter = (t?.body ?? '').replace(/\{\{(\w+)\}\}/g, (_, k: string) =>
      (({
        candidate_name: cand?.name ?? '',
        designation: o.designation,
        department: deptOf(req?.department_id)?.name ?? '',
        facility: facOf(req?.facility_id)?.name ?? '',
        ctc: `INR ${new Intl.NumberFormat('en-IN').format(Number(o.ctc))}`,
        joining_date: o.joining_date,
        terms: o.terms,
        signatory: o.created_by_name,
      }) as Record<string, string>)[k] ?? '',
    );
  }
  return {
    id: o.id,
    application_id: o.application_id,
    candidate_id: cand?.id ?? '',
    candidate_name: cand?.name ?? 'Unknown',
    job_title: job?.title ?? '—',
    designation: o.designation,
    department_name: job ? deptOf(jobReq(job)?.department_id)?.name : undefined,
    ctc: o.ctc,
    joining_date: o.joining_date,
    template_id: o.template_id,
    letter,
    status: o.status,
    version: o.version,
    sent_at: o.sent_at,
    responded_at: o.responded_at,
    decline_reason: o.decline_reason,
    onboarding_id: o.onboarding_id,
    created_by_name: o.created_by_name,
  };
}

function gateFor(o: OnbRow): { passed: boolean; missing: GateItem[] } {
  const missing: GateItem[] = [];
  if (!o.personal_details) missing.push({ code: 'PERSONAL_DETAILS', label: 'Personal details form not submitted' });
  o.documents.filter((d) => d.mandatory && !['uploaded', 'verified'].includes(d.status)).forEach((d) => missing.push({ code: 'DOC_MISSING', label: `${d.label} — ${d.status === 'rejected' ? 'rejected, re-upload needed' : 'not received'}` }));
  if (o.clinical) {
    o.credentials.filter((c) => c.mandatory && c.verification_status !== 'verified').forEach((c) => missing.push({ code: 'CREDENTIAL_NOT_VERIFIED', label: `${c.label} — ${c.verification_status === 'rejected' ? 'rejected' : 'verification pending'}` }));
    if (!o.credentials.some((c) => c.type === 'registration' || c.type === 'licence'))
      missing.push({ code: 'CREDENTIAL_NOT_VERIFIED', label: 'Council registration / licence not submitted' });
  }
  if (o.background_check.status !== 'clear') missing.push({ code: 'BACKGROUND_CHECK', label: `Background check — ${o.background_check.status.replace(/_/g, ' ')}` });
  rc.tasks()
    .filter((t) => t.onboarding_id === o.id && t.mandatory && t.status !== 'completed')
    .forEach((t) => missing.push({ code: 'TASK_INCOMPLETE', label: `Task: ${t.name} (${t.owner_team})` }));
  return { passed: missing.length === 0, missing };
}

function buildTask(t: TaskRow) {
  return { ...t, owner: empRef(t.owner_id), overdue: t.status !== 'completed' && t.due_date < today() };
}

function buildOnb(c: Ctx, o: OnbRow): Onboarding {
  const cand = rc.cands().find((x) => x.id === o.candidate_id);
  const app = rc.apps().find((a) => a.id === o.application_id);
  const job = rc.jobs().find((j) => j.id === app?.job_id);
  const tasks = rc.tasks().filter((t) => t.onboarding_id === o.id).map(buildTask);
  const gate = gateFor(o);
  const mDocs = o.documents.filter((d) => d.mandatory);
  const mCreds = o.clinical ? o.credentials.filter((x) => x.mandatory) : [];
  const mTasks = tasks.filter((t) => t.mandatory);
  const totalItems = mDocs.length + mCreds.length + mTasks.length + 2;
  const done =
    mDocs.filter((d) => ['uploaded', 'verified'].includes(d.status)).length +
    mCreds.filter((x) => x.verification_status === 'verified').length +
    mTasks.filter((t) => t.status === 'completed').length +
    (o.personal_details ? 1 : 0) +
    (o.background_check.status === 'clear' ? 1 : 0);
  const canVerify = c.can('onboarding.verify_credentials');
  return {
    ...o,
    candidate_name: cand?.name ?? 'Unknown',
    email: cand?.email ?? '',
    phone: cand?.phone ?? '',
    job_title: job?.title ?? '—',
    designation_name: desigOf(o.designation_id)?.name,
    department_name: deptOf(o.department_id)?.name,
    credentials: o.credentials.map((cr) => {
      const own = !!cr.submitted_by_id && cr.submitted_by_id === c.employee.id;
      return {
        ...cr,
        can_verify: canVerify && !own && cr.verification_status === 'pending' && o.status !== 'activated',
        cannot_verify_reason: !canVerify ? 'You do not have credential-verification permission.' : own ? 'You submitted this credential — another verifier must check it (maker-checker).' : null,
      };
    }),
    tasks,
    gate,
    progress: o.status === 'activated' ? 100 : Math.round((done / totalItems) * 100),
  };
}

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

function getReq(id: string) {
  return rc.reqs().find((r) => r.id === id) ?? notFound('Requisition');
}
function getJob(id: string) {
  return rc.jobs().find((r) => r.id === id) ?? notFound('Job posting');
}
function getApp(c: Ctx, id: string) {
  const a = rc.apps().find((r) => r.id === id) ?? notFound('Application');
  if (!appVisible(c, a)) throw new MockError(403, 'FORBIDDEN', 'You can only view candidates assigned to you.');
  return a;
}
function getOnb(id: string) {
  return rc.onb().find((r) => r.id === id) ?? notFound('Onboarding record');
}

function moveStage(c: Ctx | null, a: AppRow, to: Stage, note?: string) {
  a.stage = to;
  a.stage_entered_at = nowIso();
  a.version += 1;
  a.history.push(hist(c, `Moved to ${to}`, note));
  if (to === 'hired') {
    a.status = 'hired';
    a.hired_at = nowIso();
  }
}

function validateReqInput(body: any) {
  const fe: Record<string, string> = {};
  if (!body?.title || String(body.title).trim().length < 3) fe.title = 'Title is required';
  if (!body?.department_id) fe.department_id = 'Department is required';
  if (!body?.designation_id) fe.designation_id = 'Designation is required';
  if (!body?.facility_id) fe.facility_id = 'Facility is required';
  if (!Number.isInteger(Number(body?.headcount)) || Number(body?.headcount) < 1 || Number(body?.headcount) > 50) fe.headcount = 'Headcount must be 1–50';
  if (!body?.justification || String(body.justification).trim().length < 10) fe.justification = 'Justification (min 10 characters) is required';
  if (Object.keys(fe).length) badRequest('Please fix the highlighted fields.', fe);
}

function listOut<T>(items: T[], query: Record<string, string>) {
  return paginate(items, query);
}

/* ------------------------------------------------------------------ */
/* Public-portal rate limit (in memory)                                */
/* ------------------------------------------------------------------ */

const applyHits: number[] = [];
function rateLimit() {
  const now = Date.now();
  while (applyHits.length && now - applyHits[0]! > 60_000) applyHits.shift();
  if (applyHits.length >= 5) throw new MockError(429, 'RATE_LIMITED', 'Too many applications from this device. Please wait a minute and try again.');
  applyHits.push(now);
}

function portalJobOut(j: JobRow) {
  const r = jobReq(j);
  return {
    id: j.id,
    slug: j.slug,
    title: j.title,
    description: j.description,
    requirements: j.requirements,
    location: j.location,
    facility_id: r?.facility_id,
    department_id: r?.department_id,
    department_name: deptOf(r?.department_id)?.name,
    employment_type: r?.employment_type ?? 'permanent',
    published_at: j.published_at,
    closing_at: j.closing_at,
  };
}

const isOpenPublic = (j: JobRow) => j.status === 'published' && j.visibility === 'public' && (!j.closing_at || j.closing_at >= today());

function findOnbByToken(token: string) {
  const o = rc.onb().find((x) => x.preboarding_token === token);
  if (!o) throw new MockError(404, 'LINK_INVALID', 'This pre-boarding link is invalid or has expired. Please contact HR for a new link.');
  return o;
}

/* ------------------------------------------------------------------ */
/* Handlers                                                            */
/* ------------------------------------------------------------------ */

export function registerMock() {
  /* ---------- Approval engine hook ---------- */
  onApprovalDecision('requisition', (a, decision, comment, c) => {
    const r = rc.reqs().find((x) => x.id === a.entity_id);
    if (!r) return;
    r.status = decision === 'approved' ? 'approved' : 'rejected';
    r.decision_comment = comment ?? null;
    r.decided_by_name = c.employee.full_name;
    r.updated_at = nowIso();
    if (decision === 'approved' && budgetFor(r).over_budget && !r.over_budget_reason) r.over_budget_reason = comment ?? 'Approved over budget via approvals inbox';
    r.history.push(hist(c, decision === 'approved' ? 'Approved' : 'Rejected', comment));
    audit(c, `requisition.${decision}`, 'requisition', r.id);
  });

  // Seeded submitted requisitions need a pending item in the shared approvals inbox.
  rc.reqs()
    .filter((r) => ['submitted', 'under_review'].includes(r.status) && !r.approval_id)
    .forEach((r) => {
      const b = budgetFor(r);
      const ap = createApproval({
        entity_type: 'requisition',
        entity_id: r.id,
        module: 'recruitment',
        title: `Requisition ${r.req_no}: ${r.headcount} × ${r.title}`,
        summary: `${deptOf(r.department_id)?.name ?? ''} · ${r.employment_type}${b.over_budget ? ' · OVER BUDGET' : ''}`,
        link: `/recruitment/requisitions/${r.id}`,
        requester_id: r.requested_by,
        approver_role: 'hr_manager',
        meta: { over_budget: b.over_budget, headcount: r.headcount },
      });
      r.approval_id = ap.id;
    });

  /* ---------- Dashboard ---------- */
  mock.get('/recruitment/dashboard', (req) => {
    const c = ctx(req);
    c.require(['recruitment.view', 'recruitment.requisition.create', 'recruitment.interview.feedback']);
    const reqs = rc.reqs().filter((r) => reqVisible(c, r));
    const apps = rc.apps().filter((a) => appVisible(c, a));
    const hired = apps.filter((a) => a.hired_at);
    const tth = hired
      .map((a) => {
        const j = rc.jobs().find((x) => x.id === a.job_id);
        const r = j ? jobReq(j) : undefined;
        return r ? (new Date(a.hired_at!).getTime() - new Date(r.created_at).getTime()) / 86400000 : null;
      })
      .filter((n): n is number => n !== null);
    const appIds = new Set(apps.map((a) => a.id));
    const onbs = rc.onb().filter((o) => appIds.has(o.application_id));
    return {
      open_requisitions: reqs.filter((r) => ['approved', 'open'].includes(r.status)).length,
      pending_approval: reqs.filter((r) => ['submitted', 'under_review'].includes(r.status)).length,
      published_jobs: rc.jobs().filter((j) => j.status === 'published' && reqs.some((r) => r.id === j.requisition_id)).length,
      active_candidates: apps.filter((a) => a.status === 'active').length,
      offers_pending: rc.offers().filter((o) => o.status === 'sent' && appIds.has(o.application_id)).length,
      onboarding_in_progress: onbs.filter((o) => o.status !== 'activated').length,
      activation_blocked: onbs.filter((o) => o.status !== 'activated' && !gateFor(o).passed).length,
      avg_time_to_hire_days: tth.length ? Math.round(tth.reduce((s, n) => s + n, 0) / tth.length) : null,
      funnel: STAGES.map((s, i) => ({ stage: s, count: apps.filter((a) => STAGES.indexOf(a.stage) >= i && a.status !== 'withdrawn').length })),
      upcoming_interviews: rc
        .ints()
        .filter((i) => i.status === 'scheduled' && appIds.has(i.application_id))
        .sort((a, b) => a.scheduled_at.localeCompare(b.scheduled_at))
        .slice(0, 5)
        .map((i) => buildInterview(c, i)),
      recent_applications: [...apps].sort((a, b) => b.submitted_at.localeCompare(a.submitted_at)).slice(0, 6).map(buildApp),
    };
  });

  /* ---------- Requisitions ---------- */
  mock.get('/requisitions', (req) => {
    const c = ctx(req);
    c.require(['recruitment.view', 'recruitment.requisition.create', 'recruitment.approve_requisition']);
    const q = req.query;
    let rows = rc.reqs().filter((r) => reqVisible(c, r));
    if (q.status) rows = rows.filter((r) => q.status!.split(',').includes(r.status));
    if (q.department_id) rows = rows.filter((r) => r.department_id === q.department_id);
    if (q.q) rows = rows.filter((r) => textMatch(q.q, r.title, r.req_no));
    rows = [...rows].sort((a, b) => b.created_at.localeCompare(a.created_at));
    return listOut(rows.map((r) => buildReq(c, r)), q);
  });

  mock.get('/requisitions/budget-check', (req) => {
    const c = ctx(req);
    c.require(['recruitment.requisition.create', 'recruitment.manage']);
    return budgetFor({ id: req.query.exclude_id ?? '_new', department_id: req.query.department_id ?? '', headcount: Number(req.query.headcount ?? 1) });
  });

  mock.get('/requisitions/:id', (req) => {
    const c = ctx(req);
    const r = getReq(req.params.id!);
    if (!reqVisible(c, r)) forbidden();
    return buildReq(c, r);
  });

  mock.post('/requisitions', (req) => {
    const c = ctx(req);
    c.require(['recruitment.requisition.create', 'recruitment.manage']);
    const b = req.body ?? {};
    validateReqInput(b);
    if (!c.can('recruitment.manage') && b.department_id !== c.employee.department_id) forbidden('Hiring managers can raise requisitions for their own department only.');
    const seq = 45 + rc.reqs().filter((r) => r.created_at > '2026-11-30').length;
    const r: ReqRow = {
      id: newId('req'),
      req_no: `REQ-2026-${String(seq).padStart(3, '0')}`,
      title: String(b.title).trim(),
      facility_id: b.facility_id,
      department_id: b.department_id,
      designation_id: b.designation_id,
      grade_id: b.grade_id || null,
      employment_type: b.employment_type ?? 'permanent',
      headcount: Number(b.headcount),
      filled_count: 0,
      target_date: b.target_date || null,
      justification: String(b.justification).trim(),
      required_credentials: Array.isArray(b.required_credentials) ? b.required_credentials : [],
      over_budget_reason: b.over_budget_reason || null,
      requested_by: c.employee.id,
      status: 'draft',
      approval_id: null,
      decision_comment: null,
      decided_by_name: null,
      history: [hist(c, 'Created (draft)')],
      created_at: nowIso(),
      updated_at: nowIso(),
    };
    db.insert('rec_requisitions', r);
    audit(c, 'requisition.create', 'requisition', r.id, null, r);
    return buildReq(c, r);
  });

  mock.patch('/requisitions/:id', (req) => {
    const c = ctx(req);
    const r = getReq(req.params.id!);
    const view = buildReq(c, r);
    if (!view.can.edit) throw new MockError(409, 'INVALID_STATE', 'Only draft or rejected requisitions can be edited by the requester or HR.');
    const b = { ...r, ...req.body };
    validateReqInput(b);
    const before = { ...r };
    Object.assign(r, {
      title: b.title,
      facility_id: b.facility_id,
      department_id: b.department_id,
      designation_id: b.designation_id,
      grade_id: b.grade_id || null,
      employment_type: b.employment_type,
      headcount: Number(b.headcount),
      target_date: b.target_date || null,
      justification: b.justification,
      required_credentials: b.required_credentials ?? [],
      over_budget_reason: b.over_budget_reason || null,
      updated_at: nowIso(),
    });
    r.history.push(hist(c, 'Edited'));
    audit(c, 'requisition.update', 'requisition', r.id, before, r);
    return buildReq(c, r);
  });

  mock.post('/requisitions/:id/submit', (req) => {
    const c = ctx(req);
    const r = getReq(req.params.id!);
    if (!buildReq(c, r).can.submit) throw new MockError(409, 'INVALID_STATE', 'This requisition cannot be submitted in its current state.');
    const budget = budgetFor(r);
    if (budget.over_budget && !r.over_budget_reason && !req.body?.over_budget_reason)
      throw new MockError(409, 'OVER_BUDGET', `Over sanctioned headcount (${budget.current + budget.in_pipeline + r.headcount} vs ${budget.sanctioned}). Provide an override justification to submit.`);
    if (req.body?.over_budget_reason) r.over_budget_reason = req.body.over_budget_reason;
    r.status = 'submitted';
    r.updated_at = nowIso();
    const d = deptOf(r.department_id);
    const ap = createApproval({
      entity_type: 'requisition',
      entity_id: r.id,
      module: 'recruitment',
      title: `Requisition ${r.req_no}: ${r.headcount} × ${r.title}`,
      summary: `${d?.name ?? ''} · ${r.employment_type}${budget.over_budget ? ' · OVER BUDGET' : ''}`,
      link: `/recruitment/requisitions/${r.id}`,
      requester_id: c.employee.id,
      approver_role: 'hr_manager',
      meta: { over_budget: budget.over_budget, headcount: r.headcount },
    });
    r.approval_id = ap.id;
    r.history.push(hist(c, 'Submitted for approval', budget.over_budget ? `Over budget — override: ${r.over_budget_reason}` : null));
    audit(c, 'requisition.submit', 'requisition', r.id);
    return buildReq(c, r);
  });

  mock.post('/requisitions/:id/review', (req) => {
    const c = ctx(req);
    c.require('recruitment.approve_requisition');
    const r = getReq(req.params.id!);
    if (r.requested_by === c.employee.id) throw new MockError(403, 'SELF_APPROVAL_FORBIDDEN', 'You cannot review your own requisition.');
    if (r.status !== 'submitted') throw new MockError(409, 'INVALID_STATE', 'Only submitted requisitions can be taken under review.');
    r.status = 'under_review';
    r.updated_at = nowIso();
    r.history.push(hist(c, 'Taken under review'));
    return buildReq(c, r);
  });

  const decide = (decision: 'approved' | 'rejected') => (req: MockRequest) => {
    const c = ctx(req);
    c.require('recruitment.approve_requisition');
    const r = getReq(req.params.id!);
    if (r.requested_by === c.employee.id) throw new MockError(403, 'SELF_APPROVAL_FORBIDDEN', 'You cannot approve your own requisition.');
    if (!['submitted', 'under_review'].includes(r.status)) throw new MockError(409, 'INVALID_STATE', 'This requisition is not awaiting a decision.');
    const comment: string | undefined = req.body?.comment?.trim() || undefined;
    if (decision === 'rejected' && (!comment || comment.length < 3)) badRequest('A reason is required to reject.', { comment: 'Reason is required' });
    if (decision === 'approved' && budgetFor(r).over_budget) {
      const override: string | undefined = req.body?.override_reason?.trim();
      if (!override && !r.over_budget_reason) throw new MockError(409, 'OVER_BUDGET', 'This requisition exceeds sanctioned headcount. A documented override reason is required to approve.');
      if (override) r.over_budget_reason = override;
    }
    const ap = r.approval_id ? col.approvals().find((x) => x.id === r.approval_id && x.status === 'pending') : undefined;
    if (ap) {
      decideApproval(c, ap.id, decision, comment ?? (decision === 'approved' ? 'Approved' : undefined)); // triggers onApprovalDecision
    } else {
      r.status = decision;
      r.decision_comment = comment ?? null;
      r.decided_by_name = c.employee.full_name;
      r.updated_at = nowIso();
      r.history.push(hist(c, decision === 'approved' ? 'Approved' : 'Rejected', comment));
      notify(r.requested_by, `Requisition ${r.req_no} ${decision}`, comment, `/recruitment/requisitions/${r.id}`);
      audit(c, `requisition.${decision}`, 'requisition', r.id);
    }
    return buildReq(c, r);
  };
  mock.post('/requisitions/:id/approve', decide('approved'));
  mock.post('/requisitions/:id/reject', decide('rejected'));

  mock.post('/requisitions/:id/close', (req) => {
    const c = ctx(req);
    c.require('recruitment.manage');
    const r = getReq(req.params.id!);
    if (!buildReq(c, r).can.close) throw new MockError(409, 'INVALID_STATE', 'This requisition cannot be closed.');
    const reason = req.body?.reason?.trim();
    if (!reason) badRequest('A reason is required to close.', { reason: 'Required' });
    r.status = 'closed';
    r.updated_at = nowIso();
    r.history.push(hist(c, 'Closed', reason));
    cancelApprovalsFor('requisition', r.id);
    rc.jobs()
      .filter((j) => j.requisition_id === r.id && j.status === 'published')
      .forEach((j) => (j.status = 'closed'));
    audit(c, 'requisition.close', 'requisition', r.id);
    return buildReq(c, r);
  });

  /* ---------- Jobs ---------- */
  mock.get('/jobs', (req) => {
    const c = ctx(req);
    c.require(['recruitment.view', 'recruitment.interview.feedback', 'recruitment.requisition.create']);
    const q = req.query;
    let rows = rc.jobs().filter((j) => {
      const r = jobReq(j);
      if (r && reqVisible(c, r)) return true;
      return rc.apps().some((a) => a.job_id === j.id && appVisible(c, a));
    });
    if (q.status) rows = rows.filter((j) => q.status!.split(',').includes(j.status));
    if (q.q) rows = rows.filter((j) => textMatch(q.q, j.title, j.slug));
    rows = [...rows].sort((a, b) => b.created_at.localeCompare(a.created_at));
    return listOut(rows.map(buildJob), q);
  });

  mock.get('/jobs/:id', (req) => {
    const c = ctx(req);
    const j = getJob(req.params.id!);
    const r = jobReq(j);
    if (!(r && reqVisible(c, r)) && !rc.apps().some((a) => a.job_id === j.id && appVisible(c, a))) forbidden();
    return buildJob(j);
  });

  mock.post('/jobs', (req) => {
    const c = ctx(req);
    c.require('recruitment.manage');
    const b = req.body ?? {};
    const r = getReq(b.requisition_id);
    if (!['approved', 'open'].includes(r.status)) throw new MockError(409, 'REQUISITION_NOT_APPROVED', `Requisition ${r.req_no} is ${r.status.replace('_', ' ')} — job postings can only be created from an approved requisition.`);
    const fe: Record<string, string> = {};
    if (!b.title || b.title.trim().length < 3) fe.title = 'Title is required';
    if (!b.description || b.description.trim().length < 20) fe.description = 'Description (min 20 characters) is required';
    if (!b.closing_at) fe.closing_at = 'Closing date is required';
    else if (b.closing_at < today()) fe.closing_at = 'Closing date cannot be in the past';
    if (!['internal', 'public'].includes(b.visibility)) fe.visibility = 'Choose visibility';
    if (Object.keys(fe).length) badRequest('Please fix the highlighted fields.', fe);
    let slug = `${b.title}-${facOf(r.facility_id)?.code ?? ''}`.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '');
    if (rc.jobs().some((j) => j.slug === slug)) slug = `${slug}-${Math.random().toString(36).slice(2, 6)}`;
    const j: JobRow = {
      id: newId('job'),
      slug,
      requisition_id: r.id,
      title: b.title.trim(),
      description: b.description.trim(),
      requirements: b.requirements ?? '',
      location: b.location || facOf(r.facility_id)?.name || '',
      channels: Array.isArray(b.channels) ? b.channels : ['careers_page'],
      visibility: b.visibility,
      status: 'draft',
      published_at: null,
      closing_at: b.closing_at,
      created_at: nowIso(),
    };
    db.insert('rec_jobs', j);
    audit(c, 'job.create', 'job_posting', j.id, null, j);
    return buildJob(j);
  });

  mock.patch('/jobs/:id', (req) => {
    const c = ctx(req);
    c.require('recruitment.manage');
    const j = getJob(req.params.id!);
    if (j.status === 'closed') throw new MockError(409, 'INVALID_STATE', 'Closed postings cannot be edited.');
    const b = req.body ?? {};
    if (b.closing_at && b.closing_at < today()) badRequest('Closing date cannot be in the past', { closing_at: 'Closing date cannot be in the past' });
    ['title', 'description', 'requirements', 'location', 'channels', 'visibility', 'closing_at'].forEach((k) => {
      if (b[k] !== undefined) (j as any)[k] = b[k];
    });
    audit(c, 'job.update', 'job_posting', j.id);
    return buildJob(j);
  });

  const publish = (req: MockRequest) => {
    const c = ctx(req);
    c.require('recruitment.manage');
    const j = getJob(req.params.id!);
    const r = jobReq(j);
    if (!r || !['approved', 'open'].includes(r.status)) throw new MockError(409, 'REQUISITION_NOT_APPROVED', 'The linked requisition is not approved — this posting cannot be published.');
    if (j.status === 'published') return buildJob(j);
    if (!j.closing_at || j.closing_at < today()) badRequest('Set a closing date in the future before publishing.', { closing_at: 'Closing date must be in the future' });
    j.status = 'published';
    j.published_at = nowIso();
    if (r.status === 'approved') {
      r.status = 'open';
      r.history.push(hist(c, 'Published as job posting', j.title));
    }
    audit(c, 'job.publish', 'job_posting', j.id);
    return buildJob(j);
  };
  const close = (req: MockRequest) => {
    const c = ctx(req);
    c.require('recruitment.manage');
    const j = getJob(req.params.id!);
    j.status = 'closed';
    audit(c, 'job.close', 'job_posting', j.id);
    return buildJob(j);
  };
  mock.post('/jobs/:id/publish', publish);
  mock.patch('/jobs/:id/close', close);
  mock.post('/admin/jobs/:id/publish', publish);
  mock.patch('/admin/jobs/:id/close', close);

  /* ---------- Applications / pipeline ---------- */
  mock.get('/applications', (req) => {
    const c = ctx(req);
    c.require(['recruitment.view', 'recruitment.interview.feedback']);
    const q = req.query;
    let rows = rc.apps().filter((a) => appVisible(c, a));
    if (q.job_id) rows = rows.filter((a) => a.job_id === q.job_id);
    if (q.stage) rows = rows.filter((a) => a.stage === q.stage);
    if (q.status) rows = rows.filter((a) => q.status!.split(',').includes(a.status));
    if (q.q) {
      rows = rows.filter((a) => {
        const cand = rc.cands().find((x) => x.id === a.candidate_id);
        return textMatch(q.q, cand?.name, cand?.email, cand?.phone);
      });
    }
    rows = [...rows].sort((a, b) => b.submitted_at.localeCompare(a.submitted_at));
    return listOut(rows.map(buildApp), { page_size: '200', ...q });
  });

  mock.patch('/applications/:id/stage', (req) => {
    const c = ctx(req);
    if (!canManageApp(c)) throw new MockError(403, 'FORBIDDEN', 'Only recruiters can move pipeline stages. Hiring managers can recommend via notes.');
    const a = getApp(c, req.params.id!);
    const b = req.body ?? {};
    if (b.version !== undefined && Number(b.version) !== a.version)
      throw new MockError(409, 'VERSION_CONFLICT', 'This candidate was updated by someone else. The board has been refreshed — please try again.');
    if (a.status !== 'active') throw new MockError(409, 'INVALID_STATE', `This application is already ${a.status}.`);
    const to: string = b.to_stage;
    if (to === 'rejected' || to === 'withdrawn') {
      const reason = b.reason?.trim();
      if (!reason || reason.length < 3) badRequest('A reason is required to reject or withdraw.', { reason: 'Required' });
      a.status = to;
      a.close_reason = reason;
      a.version += 1;
      a.history.push(hist(c, to === 'rejected' ? 'Rejected' : 'Withdrawn', reason));
      rc.ints()
        .filter((i) => i.application_id === a.id && i.status === 'scheduled')
        .forEach((i) => (i.status = 'cancelled'));
      audit(c, `application.${to}`, 'application', a.id, null, { reason });
      return buildApp(a);
    }
    const from = STAGES.indexOf(a.stage);
    const target = STAGES.indexOf(to as Stage);
    if (target < 0) badRequest('Unknown stage');
    if (target !== from + 1) throw new MockError(409, 'INVALID_TRANSITION', `Cannot move from ${a.stage} to ${to}. Stages cannot be skipped or reversed.`);
    if (to === 'selected') {
      const ints = rc.ints().filter((i) => i.application_id === a.id && i.status !== 'cancelled' && i.status !== 'no_show');
      if (!ints.length) throw new MockError(409, 'FEEDBACK_INCOMPLETE', 'Schedule and complete at least one interview before selecting.');
      const pending = ints.flatMap((i) => i.interviewer_ids.filter((id) => !i.feedback.some((f) => f.interviewer_id === id)).map((id) => empById(id)?.full_name ?? id));
      if (pending.length) throw new MockError(409, 'FEEDBACK_INCOMPLETE', `Selection is blocked until all interview feedback is in. Pending: ${pending.join(', ')}.`);
    }
    if (to === 'offer') {
      const o = rc.offers().find((x) => x.application_id === a.id && x.status !== 'superseded');
      if (!o) throw new MockError(409, 'OFFER_REQUIRED', 'Generate and send an offer to move this candidate to the Offer stage.');
    }
    if (to === 'hired') throw new MockError(409, 'ACTIVATION_REQUIRED', 'Candidates move to Hired automatically when onboarding is activated.');
    moveStage(c, a, to as Stage, b.note);
    audit(c, 'application.stage_changed', 'application', a.id, { stage: STAGES[from] }, { stage: to });
    return buildApp(a);
  });

  /* ---------- Candidates ---------- */
  mock.get('/candidates', (req) => {
    const c = ctx(req);
    c.require(['recruitment.view', 'recruitment.interview.feedback']);
    const q = req.query;
    const visibleApps = rc.apps().filter((a) => appVisible(c, a));
    const ids = new Set(visibleApps.map((a) => a.candidate_id));
    let rows = rc.cands().filter((x) => ids.has(x.id));
    if (q.q) rows = rows.filter((x) => textMatch(q.q, x.name, x.email, x.phone, x.current_role));
    if (q.source) rows = rows.filter((x) => x.source === q.source);
    rows = [...rows].sort((a, b) => b.created_at.localeCompare(a.created_at));
    return listOut(
      rows.map((x) => {
        const apps = visibleApps.filter((a) => a.candidate_id === x.id);
        const latest = apps.sort((a, b) => b.submitted_at.localeCompare(a.submitted_at))[0];
        return {
          id: x.id,
          name: x.name,
          email: x.email,
          phone: x.phone,
          source: x.source,
          current_role: x.current_role,
          experience_years: x.experience_years,
          rating: x.rating,
          duplicate_of: x.duplicate_of,
          prior_employee_id: x.prior_employee_id,
          created_at: x.created_at,
          latest_application: latest ? buildApp(latest) : null,
          application_count: apps.length,
        };
      }),
      q,
    );
  });

  mock.get('/candidates/:id', (req) => {
    const c = ctx(req);
    c.require(['recruitment.view', 'recruitment.interview.feedback']);
    const x = rc.cands().find((r) => r.id === req.params.id) ?? notFound('Candidate');
    const apps = rc.apps().filter((a) => a.candidate_id === x.id && appVisible(c, a));
    if (!apps.length) throw new MockError(403, 'FORBIDDEN', 'You can only view candidates assigned to you.');
    const appIds = new Set(apps.map((a) => a.id));
    const confidential = seesConfidential(c);
    const interviews = rc.ints().filter((i) => appIds.has(i.application_id) && (isHr(c) || c.can('recruitment.requisition.create') || i.interviewer_ids.includes(c.employee.id))).map((i) => buildInterview(c, i));
    const offers = isHr(c) ? rc.offers().filter((o) => appIds.has(o.application_id)).map(buildOffer) : [];
    const timeline = apps
      .flatMap((a) => a.history.map((hh) => ({ ...hh, action: `${hh.action} — ${rc.jobs().find((j) => j.id === a.job_id)?.title ?? ''}` })))
      .concat(x.notes.map((n) => ({ id: n.id, at: n.at, by_name: n.by_name, action: 'Note added', note: n.text })))
      .sort((a, b) => b.at.localeCompare(a.at));
    if (!isHr(c)) audit(c, 'candidate.view_restricted', 'candidate', x.id);
    return {
      ...x,
      email: isHr(c) ? x.email : x.email.replace(/^(.).*(@.*)$/, '$1•••$2'),
      phone: isHr(c) ? x.phone : x.phone.replace(/\d(?=\d{2})/g, '•'),
      notes: isHr(c) || c.can('recruitment.requisition.create') ? x.notes : [],
      credentials: confidential ? x.credentials : undefined,
      background_check: confidential ? x.background_check : undefined,
      restricted: !confidential,
      applications: apps.map(buildApp),
      interviews,
      offers,
      timeline,
    };
  });

  mock.post('/candidates', (req) => {
    const c = ctx(req);
    c.require('recruitment.manage');
    const b = req.body ?? {};
    const fe: Record<string, string> = {};
    if (!b.name || b.name.trim().length < 2) fe.name = 'Name is required';
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(b.email ?? '')) fe.email = 'Valid email is required';
    if (!/^[+\d][\d\s-]{7,}$/.test(b.phone ?? '')) fe.phone = 'Valid phone is required';
    if (!b.job_id) fe.job_id = 'Job is required';
    if (Object.keys(fe).length) badRequest('Please fix the highlighted fields.', fe);
    const job = getJob(b.job_id);
    const norm = (p: string) => p.replace(/\D/g, '').slice(-10);
    const dup = rc.cands().find((x) => x.email.toLowerCase() === b.email.toLowerCase() || norm(x.phone) === norm(b.phone));
    if (dup && !b.force) throw new MockError(409, 'DUPLICATE_CANDIDATE', `A candidate with this email/phone already exists: ${dup.name}. Confirm to link this application to the existing profile.`);
    let cand = dup;
    if (!cand) {
      cand = {
        id: newId('cand'),
        name: b.name.trim(),
        email: b.email.trim(),
        phone: b.phone.trim(),
        source: b.source || 'manual',
        location: '',
        current_role: b.current_role ?? '',
        experience_years: b.experience_years ? Number(b.experience_years) : undefined,
        skills: [],
        resume_file_name: b.resume_file_name ?? null,
        consent_version: null,
        consent_at: null,
        prior_employee_id: null,
        duplicate_of: null,
        rating: null,
        notes: [],
        credentials: [],
        background_check: null,
        created_at: nowIso(),
      };
      db.insert('rec_candidates', cand);
    }
    if (rc.apps().some((a) => a.candidate_id === cand!.id && a.job_id === job.id)) throw new MockError(409, 'DUPLICATE_CANDIDATE', `${cand.name} has already applied for this job.`);
    const a: AppRow = {
      id: newId('app'),
      candidate_id: cand.id,
      job_id: job.id,
      stage: 'applied',
      status: 'active',
      source: b.source || 'manual',
      submitted_at: nowIso(),
      stage_entered_at: nowIso(),
      hired_at: null,
      version: 1,
      duplicate: !!dup,
      close_reason: null,
      history: [hist(c, 'Added by recruiter', dup ? 'Linked to existing candidate profile (duplicate merged)' : null)],
    };
    db.insert('rec_applications', a);
    audit(c, 'application.create', 'application', a.id);
    return buildApp(a);
  });

  mock.post('/candidates/:id/notes', (req) => {
    const c = ctx(req);
    c.require(['recruitment.manage', 'recruitment.requisition.create']);
    const x = rc.cands().find((r) => r.id === req.params.id) ?? notFound('Candidate');
    if (!rc.apps().some((a) => a.candidate_id === x.id && appVisible(c, a))) forbidden();
    const text = req.body?.text?.trim();
    if (!text) badRequest('Note text is required', { text: 'Required' });
    const n = { id: newId('cn'), by_name: c.employee.full_name, at: nowIso(), text };
    x.notes.unshift(n);
    return n;
  });

  mock.patch('/candidates/:id', (req) => {
    const c = ctx(req);
    c.require('recruitment.manage');
    const x = rc.cands().find((r) => r.id === req.params.id) ?? notFound('Candidate');
    if (req.body?.rating !== undefined) {
      const n = Number(req.body.rating);
      if (!(n >= 1 && n <= 5)) badRequest('Rating must be 1–5');
      x.rating = n;
    }
    if (req.body?.background_check && seesConfidential(c)) x.background_check = req.body.background_check;
    audit(c, 'candidate.update', 'candidate', x.id);
    return { ok: true };
  });

  /* ---------- Interviews ---------- */
  mock.get('/interviews', (req) => {
    const c = ctx(req);
    c.require(['recruitment.view', 'recruitment.interview.feedback']);
    const q = req.query;
    let rows = rc.ints().filter((i) => {
      if (i.interviewer_ids.includes(c.employee.id)) return true;
      const a = rc.apps().find((x) => x.id === i.application_id);
      return !!a && (c.can('recruitment.view') || c.can('recruitment.requisition.create')) && appVisible(c, a);
    });
    if (q.mine === 'true') rows = rows.filter((i) => i.interviewer_ids.includes(c.employee.id));
    if (q.status) rows = rows.filter((i) => q.status!.split(',').includes(i.status));
    if (q.application_id) rows = rows.filter((i) => i.application_id === q.application_id);
    rows = [...rows].sort((a, b) => b.scheduled_at.localeCompare(a.scheduled_at));
    return listOut(rows.map((i) => buildInterview(c, i)), { page_size: '100', ...q });
  });

  mock.post('/applications/:id/interviews', (req) => {
    const c = ctx(req);
    const a = getApp(c, req.params.id!);
    const job = rc.jobs().find((j) => j.id === a.job_id);
    const r = job ? jobReq(job) : undefined;
    const ownDeptHm = c.can('recruitment.requisition.create') && r?.department_id === c.employee.department_id;
    if (!c.can('recruitment.manage') && !ownDeptHm) forbidden('You can schedule interviews only for your own requisitions.');
    if (a.status !== 'active') throw new MockError(409, 'INVALID_STATE', 'Cannot schedule an interview for a closed application.');
    if (!['screened', 'interview'].includes(a.stage)) throw new MockError(409, 'INVALID_TRANSITION', 'Interviews can be scheduled once the candidate is screened.');
    const b = req.body ?? {};
    const fe: Record<string, string> = {};
    if (!b.round) fe.round = 'Round is required';
    if (!Array.isArray(b.interviewer_ids) || !b.interviewer_ids.length) fe.interviewer_ids = 'Pick at least one interviewer';
    if (!b.scheduled_at) fe.scheduled_at = 'Date & time are required';
    else if (new Date(b.scheduled_at).getTime() < Date.now()) fe.scheduled_at = 'Slot must be in the future';
    if (b.mode === 'online' && !/^https?:\/\//.test(b.meeting_link ?? '')) fe.meeting_link = 'A valid meeting link is required for online interviews';
    if (b.mode === 'in_person' && !b.location) fe.location = 'Location is required for in-person interviews';
    if (Object.keys(fe).length) badRequest('Please fix the highlighted fields.', fe);
    const i: IntRow = {
      id: newId('int'),
      application_id: a.id,
      round: b.round,
      interviewer_ids: b.interviewer_ids,
      scheduled_at: new Date(b.scheduled_at).toISOString(),
      duration_min: Number(b.duration_min) || 45,
      mode: b.mode === 'online' ? 'online' : 'in_person',
      location: b.location || null,
      meeting_link: b.meeting_link || null,
      status: 'scheduled',
      feedback: [],
    };
    db.insert('rec_interviews', i);
    if (a.stage === 'screened') moveStage(c, a, 'interview', `${b.round} interview scheduled`);
    else a.history.push(hist(c, `${b.round} interview scheduled`));
    const cand = rc.cands().find((x) => x.id === a.candidate_id);
    b.interviewer_ids.forEach((id: string) => notify(id, `Interview scheduled: ${cand?.name}`, `${b.round} · ${new Date(i.scheduled_at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })}`, '/recruitment/interviews'));
    audit(c, 'interview.schedule', 'interview', i.id, null, i);
    return buildInterview(c, i);
  });

  mock.patch('/interviews/:id', (req) => {
    const c = ctx(req);
    c.require('recruitment.manage');
    const i = rc.ints().find((x) => x.id === req.params.id) ?? notFound('Interview');
    const b = req.body ?? {};
    if (b.status && ['cancelled', 'no_show', 'completed'].includes(b.status)) i.status = b.status;
    if (b.scheduled_at) {
      if (new Date(b.scheduled_at).getTime() < Date.now()) badRequest('Slot must be in the future', { scheduled_at: 'Slot must be in the future' });
      i.scheduled_at = new Date(b.scheduled_at).toISOString();
      i.status = 'scheduled';
      i.interviewer_ids.forEach((id) => notify(id, 'Interview rescheduled', new Date(i.scheduled_at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }), '/recruitment/interviews'));
    }
    audit(c, 'interview.update', 'interview', i.id, null, b);
    return buildInterview(c, i);
  });

  mock.post('/interviews/:id/feedback', (req) => {
    const c = ctx(req);
    c.require(['recruitment.interview.feedback', 'recruitment.manage']);
    const i = rc.ints().find((x) => x.id === req.params.id) ?? notFound('Interview');
    if (!i.interviewer_ids.includes(c.employee.id)) throw new MockError(403, 'FORBIDDEN', 'You are not on this interview panel.');
    if (i.status === 'cancelled') throw new MockError(409, 'INVALID_STATE', 'This interview was cancelled.');
    if (i.feedback.some((f) => f.interviewer_id === c.employee.id)) throw new MockError(409, 'ALREADY_SUBMITTED', 'You have already submitted feedback for this interview.');
    const b = req.body ?? {};
    const scores = b.scores ?? {};
    const bad = Object.values(scores).some((v) => !(Number(v) >= 1 && Number(v) <= 5));
    if (!Object.keys(scores).length || bad) badRequest('Score every criterion from 1 to 5.', { scores: 'Score every criterion 1–5' });
    if (!['proceed', 'hold', 'reject'].includes(b.recommendation)) badRequest('Choose a recommendation', { recommendation: 'Required' });
    if (!b.comments || b.comments.trim().length < 5) badRequest('Comments are required', { comments: 'Add a short justification' });
    i.feedback.push({ interviewer_id: c.employee.id, interviewer_name: c.employee.full_name, scores, comments: b.comments.trim(), recommendation: b.recommendation, submitted_at: nowIso() });
    if (i.feedback.length >= i.interviewer_ids.length) i.status = 'completed';
    const a = rc.apps().find((x) => x.id === i.application_id);
    a?.history.push(hist(c, `Interview feedback submitted (${i.round})`, `Recommendation: ${b.recommendation}`));
    audit(c, 'interview.feedback', 'interview', i.id);
    return buildInterview(c, i);
  });

  /* ---------- Offers ---------- */
  mock.get('/offer-templates', (req) => {
    const c = ctx(req);
    c.require('recruitment.offer.manage');
    return rc.templates();
  });

  mock.get('/offers', (req) => {
    const c = ctx(req);
    c.require(['recruitment.offer.manage', 'recruitment.view']);
    const q = req.query;
    let rows = rc.offers().filter((o) => {
      const a = rc.apps().find((x) => x.id === o.application_id);
      return !!a && appVisible(c, a);
    });
    if (q.status) rows = rows.filter((o) => q.status!.split(',').includes(o.status));
    else rows = rows.filter((o) => o.status !== 'superseded');
    rows = [...rows].sort((a, b) => b.sent_at.localeCompare(a.sent_at));
    return listOut(rows.map(buildOffer), q);
  });

  mock.post('/offers/preview', (req) => {
    const c = ctx(req);
    c.require('recruitment.offer.manage');
    const b = req.body ?? {};
    const a = getApp(c, b.application_id);
    return { letter: mergeLetter(b.template_id, offerVars(a, b, c)) };
  });

  function validateOffer(b: any) {
    const fe: Record<string, string> = {};
    if (!b.template_id) fe.template_id = 'Template is required';
    if (!b.designation) fe.designation = 'Designation is required';
    if (!/^\d+(\.\d{1,2})?$/.test(String(b.ctc ?? ''))) fe.ctc = 'CTC must be a number (e.g. 540000.00)';
    if (!b.joining_date) fe.joining_date = 'Joining date is required';
    else if (b.joining_date < today()) fe.joining_date = 'Joining date cannot be in the past';
    if (Object.keys(fe).length) badRequest('Please fix the highlighted fields.', fe);
  }

  mock.post('/applications/:id/offer', (req) => {
    const c = ctx(req);
    c.require('recruitment.offer.manage');
    const a = getApp(c, req.params.id!);
    if (a.status !== 'active') throw new MockError(409, 'INVALID_STATE', 'This application is closed.');
    if (!['selected', 'offer'].includes(a.stage)) throw new MockError(409, 'INVALID_TRANSITION', 'An offer can be generated only after the candidate is Selected.');
    const existing = rc.offers().find((o) => o.application_id === a.id && o.status !== 'superseded');
    if (existing && existing.status !== 'declined') throw new MockError(409, 'OFFER_EXISTS', `An offer is already ${existing.status}. Revise it instead.`);
    const b = req.body ?? {};
    validateOffer(b);
    if (existing) existing.status = 'superseded';
    const o: OfferRow = {
      id: newId('off'),
      application_id: a.id,
      designation: b.designation,
      ctc: Number(b.ctc).toFixed(2),
      joining_date: b.joining_date,
      template_id: b.template_id,
      terms: b.terms ?? '',
      letter: mergeLetter(b.template_id, offerVars(a, b, c)),
      status: 'sent',
      version: (existing?.version ?? 0) + 1,
      sent_at: nowIso(),
      responded_at: null,
      decline_reason: null,
      onboarding_id: null,
      created_by_name: c.employee.full_name,
    };
    db.insert('rec_offers', o);
    if (a.stage === 'selected') moveStage(c, a, 'offer', existing ? `Revised offer v${o.version} sent` : 'Offer sent');
    else a.history.push(hist(c, `Revised offer v${o.version} sent`));
    audit(c, 'offer.sent', 'offer', o.id, null, { ctc: o.ctc, joining_date: o.joining_date });
    return buildOffer(o);
  });

  mock.post('/offers/:id/revise', (req) => {
    const c = ctx(req);
    c.require('recruitment.offer.manage');
    const old = rc.offers().find((x) => x.id === req.params.id) ?? notFound('Offer');
    if (!['sent', 'declined'].includes(old.status)) throw new MockError(409, 'INVALID_STATE', `An ${old.status} offer cannot be revised.`);
    const a = getApp(c, old.application_id);
    const b = { template_id: old.template_id, designation: old.designation, terms: old.terms, ...req.body };
    validateOffer(b);
    old.status = 'superseded';
    const o: OfferRow = {
      ...old,
      id: newId('off'),
      designation: b.designation,
      ctc: Number(b.ctc).toFixed(2),
      joining_date: b.joining_date,
      template_id: b.template_id,
      terms: b.terms ?? '',
      letter: mergeLetter(b.template_id, offerVars(a, b, c)),
      status: 'sent',
      version: old.version + 1,
      sent_at: nowIso(),
      responded_at: null,
      decline_reason: null,
      created_by_name: c.employee.full_name,
    };
    db.insert('rec_offers', o);
    a.history.push(hist(c, `Revised offer v${o.version} sent`));
    audit(c, 'offer.revised', 'offer', o.id);
    return buildOffer(o);
  });

  // Candidate response — recorded by HR on the candidate's behalf in the console (candidate portal login is out of scope).
  mock.post('/offers/:id/accept', (req) => {
    const c = ctx(req);
    c.require('recruitment.offer.manage');
    const o = rc.offers().find((x) => x.id === req.params.id) ?? notFound('Offer');
    if (o.status !== 'sent') throw new MockError(409, 'INVALID_STATE', `This offer is ${o.status}.`);
    o.status = 'accepted';
    o.responded_at = nowIso();
    const a = rc.apps().find((x) => x.id === o.application_id);
    a?.history.push(hist(c, 'Offer accepted'));
    const job = a ? rc.jobs().find((j) => j.id === a.job_id) : undefined;
    const r = job ? jobReq(job) : undefined;
    if (r) notify(r.requested_by, 'Offer accepted', `${rc.cands().find((x) => x.id === a?.candidate_id)?.name} accepted the ${o.designation} offer.`, '/recruitment/offers');
    audit(c, 'offer.accepted', 'offer', o.id);
    return buildOffer(o);
  });

  mock.post('/offers/:id/decline', (req) => {
    const c = ctx(req);
    c.require('recruitment.offer.manage');
    const o = rc.offers().find((x) => x.id === req.params.id) ?? notFound('Offer');
    if (o.status !== 'sent') throw new MockError(409, 'INVALID_STATE', `This offer is ${o.status}.`);
    const reason = req.body?.reason?.trim();
    if (!reason) badRequest('A decline reason is required', { reason: 'Required' });
    o.status = 'declined';
    o.responded_at = nowIso();
    o.decline_reason = reason;
    rc.apps().find((x) => x.id === o.application_id)?.history.push(hist(c, 'Offer declined', reason));
    audit(c, 'offer.declined', 'offer', o.id, null, { reason });
    return buildOffer(o);
  });

  /* ---------- Onboarding ---------- */
  mock.get('/onboarding', (req) => {
    const c = ctx(req);
    c.require(['onboarding.manage', 'onboarding.verify_credentials']);
    const q = req.query;
    let rows = rc.onb().filter((o) => {
      const a = rc.apps().find((x) => x.id === o.application_id);
      return !!a && appVisible(c, a);
    });
    if (q.status) rows = rows.filter((o) => q.status!.split(',').includes(o.status));
    let out = rows.map((o) => buildOnb(c, o));
    if (q.q) out = out.filter((o) => textMatch(q.q, o.candidate_name, o.job_title));
    out.sort((a, b) => a.joining_date.localeCompare(b.joining_date));
    return listOut(out, q);
  });

  mock.get('/onboarding/:id', (req) => {
    const c = ctx(req);
    c.require(['onboarding.manage', 'onboarding.verify_credentials']);
    return buildOnb(c, getOnb(req.params.id!));
  });

  mock.post('/onboarding', (req) => {
    const c = ctx(req);
    c.require('onboarding.manage');
    const o = rc.offers().find((x) => x.id === req.body?.offer_id) ?? notFound('Offer');
    if (o.status !== 'accepted') throw new MockError(409, 'OFFER_NOT_ACCEPTED', 'Onboarding can start only after the candidate accepts the offer.');
    if (o.onboarding_id) return buildOnb(c, getOnb(o.onboarding_id));
    const a = getApp(c, o.application_id);
    const job = getJob(a.job_id);
    const r = jobReq(job)!;
    const clinical = !!desigOf(r.designation_id)?.clinical;
    const token = `pb-${Math.random().toString(36).slice(2, 8)}${Math.random().toString(36).slice(2, 6)}`;
    const deptHead = deptOf(r.department_id)?.head_id ?? null;
    const row: OnbRow = {
      id: newId('onb'),
      candidate_id: a.candidate_id,
      application_id: a.id,
      offer_id: o.id,
      designation_id: r.designation_id,
      department_id: r.department_id,
      facility_id: r.facility_id,
      grade_id: r.grade_id,
      employment_type: r.employment_type,
      reporting_manager_id: deptHead,
      joining_date: o.joining_date,
      clinical,
      status: 'pre_boarding',
      preboarding_token: token,
      preboarding_link_sent_at: nowIso(),
      personal_details: null,
      documents: DEFAULT_DOCS(clinical),
      credentials: clinical
        ? [
            { id: newId('cr'), type: 'registration', label: desigOf(r.designation_id)?.cadre === 'doctor' ? 'Medical council registration' : 'Nursing / professional council registration', issuing_body: '', number: '', issue_date: null, expiry_date: null, mandatory: true, verification_status: 'pending', evidence_name: null, submitted_by_id: null, submitted_by_name: 'Awaiting candidate upload', verified_by_name: null, verified_at: null, reject_reason: null },
          ]
        : [],
      background_check: { status: 'not_started', provider: null, remarks: null },
      employee_id: null,
      employee_code: null,
      activated_at: null,
      created_at: nowIso(),
    };
    db.insert('rec_onboarding', row);
    DEFAULT_TASKS.forEach((t) => {
      const due = new Date(`${o.joining_date}T00:00:00Z`);
      due.setUTCDate(due.getUTCDate() + t.offsetDays);
      db.insert('rec_onboarding_tasks', {
        id: newId('ot'),
        onboarding_id: row.id,
        name: t.name,
        category: t.category,
        owner_team: t.owner_team === 'Department' ? deptOf(r.department_id)?.name ?? 'Department' : t.owner_team,
        owner_id: t.owner_id ?? deptHead,
        due_date: due.toISOString().slice(0, 10),
        mandatory: t.mandatory,
        status: 'pending',
        completed_at: null,
      } satisfies TaskRow);
      if (t.owner_id) notify(t.owner_id, 'Onboarding task assigned', `${t.name} — ${rc.cands().find((x) => x.id === a.candidate_id)?.name}`, `/recruitment/onboarding/${row.id}`);
    });
    o.onboarding_id = row.id;
    a.history.push(hist(c, 'Onboarding started', 'Pre-boarding link sent to candidate'));
    audit(c, 'onboarding.create', 'onboarding', row.id);
    return buildOnb(c, row);
  });

  mock.post('/onboarding/:id/send-link', (req) => {
    const c = ctx(req);
    c.require('onboarding.manage');
    const o = getOnb(req.params.id!);
    if (o.status === 'activated') throw new MockError(409, 'INVALID_STATE', 'Already activated.');
    o.preboarding_link_sent_at = nowIso();
    audit(c, 'onboarding.link_sent', 'onboarding', o.id);
    return buildOnb(c, o);
  });

  mock.post('/onboarding/:id/tasks', (req) => {
    const c = ctx(req);
    c.require('onboarding.manage');
    const o = getOnb(req.params.id!);
    if (o.status === 'activated') throw new MockError(409, 'INVALID_STATE', 'Onboarding is complete.');
    const b = req.body ?? {};
    const fe: Record<string, string> = {};
    if (!b.name || b.name.trim().length < 3) fe.name = 'Task name is required';
    if (!b.due_date) fe.due_date = 'Due date is required';
    if (!b.owner_team) fe.owner_team = 'Owner team is required';
    if (Object.keys(fe).length) badRequest('Please fix the highlighted fields.', fe);
    const t: TaskRow = {
      id: newId('ot'),
      onboarding_id: o.id,
      name: b.name.trim(),
      category: b.category ?? 'other',
      owner_team: b.owner_team,
      owner_id: b.owner_id || null,
      due_date: b.due_date,
      mandatory: !!b.mandatory,
      status: 'pending',
      completed_at: null,
    };
    db.insert('rec_onboarding_tasks', t);
    if (t.owner_id) notify(t.owner_id, 'Onboarding task assigned', t.name, `/recruitment/onboarding/${o.id}`);
    audit(c, 'onboarding.task_add', 'onboarding_task', t.id);
    return buildTask(t);
  });

  mock.patch('/onboarding-tasks/:id', (req) => {
    const c = ctx(req);
    const t = rc.tasks().find((x) => x.id === req.params.id) ?? notFound('Task');
    if (!c.can('onboarding.manage') && t.owner_id !== c.employee.id) forbidden('Only HR or the task owner can update this task.');
    const o = getOnb(t.onboarding_id);
    if (o.status === 'activated') throw new MockError(409, 'INVALID_STATE', 'Onboarding is complete.');
    const s = req.body?.status;
    if (!['pending', 'in_progress', 'completed'].includes(s)) badRequest('Invalid status');
    t.status = s;
    t.completed_at = s === 'completed' ? nowIso() : null;
    if (o.status === 'pre_boarding') o.status = 'in_progress';
    audit(c, 'onboarding.task_update', 'onboarding_task', t.id, null, { status: s });
    return buildTask(t);
  });

  mock.patch('/onboarding/:id/documents/:docId', (req) => {
    const c = ctx(req);
    c.require('onboarding.manage');
    const o = getOnb(req.params.id!);
    const d = o.documents.find((x) => x.id === req.params.docId) ?? notFound('Document');
    const b = req.body ?? {};
    if (b.action === 'upload') {
      if (!b.file_name) badRequest('File is required');
      d.status = 'uploaded';
      d.file_name = b.file_name;
      d.uploaded_at = nowIso();
      d.uploaded_by = 'hr';
      d.reject_reason = null;
    } else if (b.action === 'verify') {
      if (d.status !== 'uploaded') throw new MockError(409, 'INVALID_STATE', 'Only uploaded documents can be verified.');
      d.status = 'verified';
    } else if (b.action === 'reject') {
      if (!b.reason?.trim()) badRequest('A reason is required', { reason: 'Required' });
      d.status = 'rejected';
      d.reject_reason = b.reason.trim();
    } else badRequest('Unknown action');
    if (o.status === 'pre_boarding') o.status = 'in_progress';
    audit(c, `onboarding.document_${b.action}`, 'onboarding', o.id, null, { document: d.type });
    return buildOnb(c, o);
  });

  mock.post('/onboarding/:id/credentials', (req) => {
    const c = ctx(req);
    c.require('onboarding.manage');
    const o = getOnb(req.params.id!);
    const b = req.body ?? {};
    const fe: Record<string, string> = {};
    if (!b.label) fe.label = 'Credential name is required';
    if (!b.issuing_body) fe.issuing_body = 'Issuing body is required';
    if (!b.number) fe.number = 'Registration / certificate number is required';
    if (!b.evidence_name) fe.evidence_name = 'Evidence upload is required';
    if (b.expiry_date && b.expiry_date < today()) fe.expiry_date = 'This credential has already expired';
    if (Object.keys(fe).length) badRequest('Please fix the highlighted fields.', fe);
    const existing = b.credential_id ? o.credentials.find((x) => x.id === b.credential_id) : undefined;
    const data = {
      type: b.type ?? existing?.type ?? 'certification',
      label: b.label,
      issuing_body: b.issuing_body,
      number: b.number,
      issue_date: b.issue_date || null,
      expiry_date: b.expiry_date || null,
      mandatory: existing?.mandatory ?? !!b.mandatory,
      verification_status: 'pending' as const,
      evidence_name: b.evidence_name,
      submitted_by_id: c.employee.id,
      submitted_by_name: `${c.employee.full_name} (on behalf of candidate)`,
      verified_by_name: null,
      verified_at: null,
      reject_reason: null,
    };
    if (existing) Object.assign(existing, data);
    else o.credentials.push({ id: newId('cr'), ...data });
    if (o.status === 'pre_boarding') o.status = 'in_progress';
    audit(c, 'onboarding.credential_submit', 'onboarding', o.id, null, { label: b.label });
    return buildOnb(c, o);
  });

  mock.post('/onboarding/:id/credentials/verify', (req) => {
    const c = ctx(req);
    c.require('onboarding.verify_credentials');
    const o = getOnb(req.params.id!);
    const b = req.body ?? {};
    const cr = o.credentials.find((x) => x.id === b.credential_id) ?? notFound('Credential');
    if (cr.submitted_by_id && cr.submitted_by_id === c.employee.id) throw new MockError(403, 'MAKER_CHECKER', 'You submitted this credential, so you cannot verify it. Ask another verifier.');
    if (!cr.number || !cr.evidence_name) throw new MockError(409, 'INVALID_STATE', 'The credential details and evidence have not been submitted yet.');
    if (!['verified', 'rejected'].includes(b.status)) badRequest('Choose Verified or Rejected');
    if (b.status === 'rejected' && !b.reason?.trim()) badRequest('A reason is required to reject.', { reason: 'Required' });
    if (b.status === 'verified' && cr.expiry_date && cr.expiry_date < today()) throw new MockError(409, 'CREDENTIAL_NOT_VERIFIED', 'This credential has expired and cannot be marked Verified.');
    cr.verification_status = b.status;
    cr.verified_by_name = c.employee.full_name;
    cr.verified_at = nowIso();
    cr.reject_reason = b.status === 'rejected' ? b.reason.trim() : null;
    audit(c, `credential.${b.status}`, 'credential_verification', cr.id, null, { label: cr.label, method: b.method ?? 'evidence' });
    return buildOnb(c, o);
  });

  mock.patch('/onboarding/:id/background-check', (req) => {
    const c = ctx(req);
    c.require('onboarding.verify_credentials');
    const o = getOnb(req.params.id!);
    const b = req.body ?? {};
    if (!['not_started', 'in_progress', 'clear', 'flagged'].includes(b.status)) badRequest('Invalid status');
    if (b.status === 'flagged' && !b.remarks?.trim()) badRequest('Remarks are required when flagging.', { remarks: 'Required' });
    o.background_check = { status: b.status, provider: b.provider ?? o.background_check.provider, remarks: b.remarks ?? o.background_check.remarks };
    audit(c, 'onboarding.background_check', 'onboarding', o.id, null, { status: b.status });
    return buildOnb(c, o);
  });

  mock.post('/onboarding/:id/activate', (req) => {
    const c = ctx(req);
    c.require('onboarding.manage');
    const o = getOnb(req.params.id!);
    // Idempotent: repeated activation returns the same employee.
    if (o.status === 'activated' && o.employee_id) {
      return { employee_id: o.employee_id, employee_code: o.employee_code, name: rc.cands().find((x) => x.id === o.candidate_id)?.name ?? '' };
    }
    const gate = gateFor(o);
    if (!gate.passed) {
      const onlyCreds = gate.missing.every((m) => m.code === 'CREDENTIAL_NOT_VERIFIED');
      const fe = Object.fromEntries(gate.missing.map((m, i) => [`missing_${i}`, m.label]));
      audit(c, 'onboarding.activation_blocked', 'onboarding', o.id, null, gate.missing);
      throw new MockError(
        409,
        onlyCreds ? 'CREDENTIAL_NOT_VERIFIED' : 'ACTIVATION_BLOCKED',
        `Activation blocked — ${gate.missing.length} item${gate.missing.length > 1 ? 's' : ''} outstanding: ${gate.missing.map((m) => m.label).join('; ')}`,
        fe,
      );
    }
    const cand = rc.cands().find((x) => x.id === o.candidate_id)!;
    const emps = col.employees();
    // Duplicate-identity guard (Core HR backstop).
    const dupe = emps.find((e) => e.personal_email?.toLowerCase() === cand.email.toLowerCase() && !['exited'].includes(e.status));
    if (dupe) throw new MockError(409, 'DUPLICATE_IDENTITY', `An active employee record already exists for this person (${dupe.employee_code}).`);
    const fac = facOf(o.facility_id);
    const maxNo = emps.reduce((m, e) => Math.max(m, Number(String(e.employee_code).split('-')[1]) || 0), 0);
    const code = `${fac?.code ?? 'CGH'}-${String(maxNo + 1).padStart(4, '0')}`;
    const [first, ...rest] = cand.name.split(' ');
    const last = rest.join(' ') || '-';
    const des = desigOf(o.designation_id);
    const dep = deptOf(o.department_id);
    const pd = o.personal_details!;
    const probEnd = new Date(`${o.joining_date}T00:00:00Z`);
    probEnd.setUTCMonth(probEnd.getUTCMonth() + 6);
    const emp: Emp = {
      id: newId('emp'),
      employee_code: code,
      first_name: first!,
      last_name: last,
      full_name: cand.name,
      gender: pd.gender === 'male' ? 'male' : 'female',
      dob: pd.dob,
      blood_group: pd.blood_group ?? 'O+',
      marital_status: 'single',
      nationality: 'Indian',
      national_id_masked: 'XXXX-XXXX-' + String(Math.floor(1000 + Math.random() * 9000)),
      photo_url: null,
      work_email: `${first!.toLowerCase()}.${last.toLowerCase().replace(/[^a-z]/g, '')}@cityhospital.example`,
      personal_email: cand.email,
      phone: cand.phone,
      present_address: pd.address,
      permanent_address: pd.address,
      emergency_contact: { name: pd.emergency_contact_name, relation: pd.emergency_contact_relation ?? 'other', phone: pd.emergency_contact_phone },
      facility_id: o.facility_id,
      department_id: o.department_id,
      designation_id: o.designation_id,
      grade_id: o.grade_id ?? 'grd_s1',
      employment_type: o.employment_type,
      staff_category: des?.clinical ? 'clinical' : dep?.type === 'support' ? 'support' : 'non_clinical',
      cadre: des?.cadre ?? 'admin',
      date_of_joining: o.joining_date,
      probation_end_date: probEnd.toISOString().slice(0, 10),
      confirmation_date: null,
      notice_period_days: des?.clinical ? 60 : 30,
      reporting_manager_id: o.reporting_manager_id,
      work_location: o.facility_id,
      status: 'probation',
      lifecycle_state: 'probation',
      clinical_access: des?.clinical ? 'active' : 'not_applicable',
      grade_code: gradeOf(o.grade_id)?.code ?? '',
      created_at: nowIso(),
      updated_at: nowIso(),
    } as Emp;
    db.insert('employees', emp);
    provisionLogin(emp);
    o.status = 'activated';
    o.employee_id = emp.id;
    o.employee_code = code;
    o.activated_at = nowIso();
    const a = rc.apps().find((x) => x.id === o.application_id);
    if (a && a.stage !== 'hired') {
      if (a.stage !== 'offer') a.stage = 'offer';
      moveStage(c, a, 'hired', `Activated as ${code}`);
    }
    const job = a ? rc.jobs().find((j) => j.id === a.job_id) : undefined;
    const r = job ? jobReq(job) : undefined;
    if (r) {
      r.filled_count += 1;
      if (r.filled_count >= r.headcount) {
        r.status = 'filled';
        r.history.push(hist(c, 'Filled — headcount reached'));
        rc.jobs()
          .filter((j) => j.requisition_id === r.id && j.status === 'published')
          .forEach((j) => (j.status = 'closed'));
      }
    }
    notifyRole('hr_manager', 'Activation complete', `${cand.name} activated as ${code}.`, `/employees/${emp.id}`);
    if (o.reporting_manager_id) notify(o.reporting_manager_id, 'New joiner activated', `${cand.name} (${code}) joins on ${o.joining_date}.`, `/employees/${emp.id}`);
    audit(c, 'employee.activated', 'employee', emp.id, null, { from_onboarding: o.id, employee_code: code, verified_credentials: o.credentials.filter((x) => x.verification_status === 'verified').map((x) => ({ label: x.label, expiry_date: x.expiry_date })) });
    return { employee_id: emp.id, employee_code: code, name: cand.name };
  });

  /* ---------- Reports ---------- */
  mock.get('/recruitment/reports/:key', (req) => {
    const c = ctx(req);
    c.require(['recruitment.view', 'recruitment.requisition.create']);
    const key = req.params.key!;
    const apps = rc.apps().filter((a) => appVisible(c, a));
    const from = req.query.from;
    const to = req.query.to;
    const inPeriod = apps.filter((a) => (!from || a.submitted_at.slice(0, 10) >= from) && (!to || a.submitted_at.slice(0, 10) <= to));
    const pct = (n: number, d: number) => (d ? `${Math.round((n / d) * 100)}%` : '—');
    if (key === 'funnel') {
      const jobs = rc.jobs().filter((j) => inPeriod.some((a) => a.job_id === j.id));
      const rows = jobs.map((j) => {
        const ja = inPeriod.filter((a) => a.job_id === j.id);
        const reached = STAGES.map((_, i) => ja.filter((a) => STAGES.indexOf(a.stage) >= i).length);
        return { job: j.title, applied: reached[0]!, screened: reached[1]!, interview: reached[2]!, selected: reached[3]!, offer: reached[4]!, hired: reached[5]!, conversion: pct(reached[5]!, reached[0]!) };
      });
      return { key, title: 'Pipeline funnel by job', columns: ['job', ...STAGES, 'conversion'].map((k) => ({ key: k, label: k[0]!.toUpperCase() + k.slice(1) })), rows };
    }
    if (key === 'source') {
      const sources = Array.from(new Set(inPeriod.map((a) => a.source)));
      const rows = sources.map((s) => {
        const sa = inPeriod.filter((a) => a.source === s);
        const interviewed = sa.filter((a) => STAGES.indexOf(a.stage) >= 2).length;
        const offers = sa.filter((a) => STAGES.indexOf(a.stage) >= 4).length;
        const hired = sa.filter((a) => a.stage === 'hired').length;
        return { source: s.replace(/_/g, ' '), applications: sa.length, interviewed, offers, hired, hire_rate: pct(hired, sa.length) };
      });
      return { key, title: 'Source effectiveness', columns: [{ key: 'source', label: 'Source' }, { key: 'applications', label: 'Applications' }, { key: 'interviewed', label: 'Interviewed' }, { key: 'offers', label: 'Offers' }, { key: 'hired', label: 'Hired' }, { key: 'hire_rate', label: 'Hire rate' }], rows };
    }
    if (key === 'time_to_hire') {
      const rows = inPeriod
        .filter((a) => a.hired_at)
        .map((a) => {
          const j = rc.jobs().find((x) => x.id === a.job_id);
          const r = j ? jobReq(j) : undefined;
          const cand = rc.cands().find((x) => x.id === a.candidate_id);
          const days = (from: string) => Math.round((new Date(a.hired_at!).getTime() - new Date(from).getTime()) / 86400000);
          return {
            candidate: cand?.name ?? '',
            role: j?.title ?? '',
            department: deptOf(r?.department_id)?.name ?? '',
            requisition_raised: r?.created_at.slice(0, 10) ?? '',
            applied: a.submitted_at.slice(0, 10),
            hired: a.hired_at!.slice(0, 10),
            days_from_requisition: r ? days(r.created_at) : null,
            days_from_application: days(a.submitted_at),
          };
        });
      return {
        key,
        title: 'Time to hire',
        columns: [
          { key: 'candidate', label: 'Candidate' },
          { key: 'role', label: 'Role' },
          { key: 'department', label: 'Department' },
          { key: 'requisition_raised', label: 'Requisition raised' },
          { key: 'applied', label: 'Applied' },
          { key: 'hired', label: 'Hired / activated' },
          { key: 'days_from_requisition', label: 'Days (req → hire)' },
          { key: 'days_from_application', label: 'Days (apply → hire)' },
        ],
        rows,
      };
    }
    if (key === 'offers') {
      const appIds = new Set(inPeriod.map((a) => a.id));
      const offers = rc.offers().filter((o) => appIds.has(o.application_id) && o.status !== 'superseded');
      const byRole = Array.from(new Set(offers.map((o) => o.designation)));
      const rows = byRole.map((role) => {
        const ro = offers.filter((o) => o.designation === role);
        const acc = ro.filter((o) => o.status === 'accepted').length;
        return { role, sent: ro.length, accepted: acc, declined: ro.filter((o) => o.status === 'declined').length, pending: ro.filter((o) => o.status === 'sent').length, acceptance_rate: pct(acc, ro.length) };
      });
      return { key, title: 'Offer acceptance', columns: [{ key: 'role', label: 'Role' }, { key: 'sent', label: 'Sent' }, { key: 'accepted', label: 'Accepted' }, { key: 'declined', label: 'Declined' }, { key: 'pending', label: 'Pending' }, { key: 'acceptance_rate', label: 'Acceptance rate' }], rows };
    }
    if (key === 'rejections') {
      const rows = inPeriod
        .filter((a) => a.status === 'rejected' || a.status === 'withdrawn')
        .map((a) => ({ candidate: rc.cands().find((x) => x.id === a.candidate_id)?.name ?? '', job: rc.jobs().find((j) => j.id === a.job_id)?.title ?? '', outcome: a.status, stage: a.stage, reason: a.close_reason ?? '' }));
      return { key, title: 'Rejection & withdrawal reasons', columns: [{ key: 'candidate', label: 'Candidate' }, { key: 'job', label: 'Job' }, { key: 'outcome', label: 'Outcome' }, { key: 'stage', label: 'Stage' }, { key: 'reason', label: 'Reason' }], rows };
    }
    if (key === 'requisitions') {
      const rows = rc
        .reqs()
        .filter((r) => reqVisible(c, r))
        .map((r) => ({ req_no: r.req_no, title: r.title, department: deptOf(r.department_id)?.name ?? '', status: r.status, headcount: r.headcount, filled: r.filled_count, ageing_days: Math.round((Date.now() - new Date(r.created_at).getTime()) / 86400000), over_budget: budgetFor(r).over_budget ? 'Yes' : 'No' }));
      return { key, title: 'Open requisitions', columns: [{ key: 'req_no', label: 'Req #' }, { key: 'title', label: 'Title' }, { key: 'department', label: 'Department' }, { key: 'status', label: 'Status' }, { key: 'headcount', label: 'Headcount' }, { key: 'filled', label: 'Filled' }, { key: 'ageing_days', label: 'Ageing (days)' }, { key: 'over_budget', label: 'Over budget' }], rows };
    }
    notFound('Report');
  });

  mock.post('/recruitment/reports/:key/export', (req) => {
    const c = ctx(req);
    c.require(['recruitment.view', 'recruitment.requisition.create']);
    audit(c, 'report.export', 'recruitment_report', req.params.key!);
    return { ok: true };
  });

  /* ---------- Public portal (no auth) ---------- */
  mock.get('/portal/jobs', (req) => {
    const q = req.query;
    let rows = rc.jobs().filter(isOpenPublic).map(portalJobOut);
    if (q.q) rows = rows.filter((j) => textMatch(q.q, j.title, j.description, j.department_name));
    if (q.department_id) rows = rows.filter((j) => j.department_id === q.department_id);
    if (q.employment_type) rows = rows.filter((j) => j.employment_type === q.employment_type);
    if (q.facility_id) rows = rows.filter((j) => j.facility_id === q.facility_id);
    const facets = {
      departments: Array.from(new Map(rc.jobs().filter(isOpenPublic).map(portalJobOut).map((j) => [j.department_id, { id: j.department_id, name: j.department_name }])).values()),
      facilities: Array.from(new Map(rc.jobs().filter(isOpenPublic).map(portalJobOut).map((j) => [j.facility_id, { id: j.facility_id, name: facOf(j.facility_id)?.name }])).values()),
    };
    return { ...paginate(rows, q), facets };
  });

  mock.get('/portal/jobs/:slug', (req) => {
    const j = rc.jobs().find((x) => x.slug === req.params.slug);
    if (!j || !isOpenPublic(j)) throw new MockError(404, 'not_found', 'This job is no longer accepting applications.');
    return portalJobOut(j);
  });

  mock.post('/portal/jobs/:id/apply', (req) => {
    const j = rc.jobs().find((x) => x.id === req.params.id);
    if (!j || !isOpenPublic(j)) throw new MockError(404, 'not_found', 'This job is no longer accepting applications.');
    rateLimit();
    const b = req.body ?? {};
    const fe: Record<string, string> = {};
    if (!b.name || String(b.name).trim().length < 2 || String(b.name).length > 100) fe.name = 'Enter your full name';
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(b.email ?? '')) fe.email = 'Enter a valid email address';
    if (!/^[+\d][\d\s-]{7,15}$/.test(b.phone ?? '')) fe.phone = 'Enter a valid phone number';
    if (!/\.(pdf|doc|docx)$/i.test(b.resume_file_name ?? '')) fe.resume = 'Upload your resume (PDF or Word)';
    if (Number(b.resume_size_kb) > 5 * 1024) fe.resume = 'Resume must be 5 MB or smaller';
    if (Object.keys(fe).length) badRequest('Please fix the highlighted fields.', fe);
    if (b.consent !== true || b.consent_version !== CONSENT_VERSION) throw new MockError(422, 'CONSENT_REQUIRED', 'Please read and accept the privacy notice to apply.', { consent: 'Consent is required' });
    const norm = (p: string) => p.replace(/\D/g, '').slice(-10);
    const existing = rc.cands().find((x) => x.email.toLowerCase() === b.email.trim().toLowerCase() || norm(x.phone) === norm(b.phone));
    if (existing && rc.apps().some((a) => a.candidate_id === existing.id && a.job_id === j.id))
      throw new MockError(409, 'DUPLICATE_CANDIDATE', 'You have already applied for this position. Our team will contact you about your existing application.');
    let cand = existing;
    if (!cand) {
      cand = {
        id: newId('cand'),
        name: String(b.name).trim(),
        email: String(b.email).trim(),
        phone: String(b.phone).trim(),
        source: b.source || 'careers_page',
        location: '',
        current_role: '',
        skills: [],
        resume_file_name: b.resume_file_name,
        resume_summary: b.cover_note ? String(b.cover_note).slice(0, 1000) : undefined,
        consent_version: b.consent_version,
        consent_at: nowIso(),
        prior_employee_id: col.employees().find((e) => e.personal_email?.toLowerCase() === String(b.email).toLowerCase())?.id ?? null,
        duplicate_of: null,
        rating: null,
        notes: [],
        credentials: [],
        background_check: null,
        created_at: nowIso(),
      };
      db.insert('rec_candidates', cand);
    } else {
      cand.consent_version = b.consent_version;
      cand.consent_at = nowIso();
      cand.resume_file_name = b.resume_file_name;
    }
    const a: AppRow = {
      id: newId('app'),
      candidate_id: cand.id,
      job_id: j.id,
      stage: 'applied',
      status: 'active',
      source: b.source || 'careers_page',
      submitted_at: nowIso(),
      stage_entered_at: nowIso(),
      hired_at: null,
      version: 1,
      duplicate: !!existing,
      close_reason: null,
      history: [{ id: newId('h'), at: nowIso(), by_name: 'Candidate', action: 'Applied via careers portal', note: existing ? 'Matched existing candidate profile (merged)' : null }],
    };
    db.insert('rec_applications', a);
    notifyRole('hr_manager', 'Application received', `${cand.name} applied for ${j.title}.`, `/recruitment/jobs/${j.id}/pipeline`);
    notifyRole('hr_executive', 'Application received', `${cand.name} applied for ${j.title}.`, `/recruitment/jobs/${j.id}/pipeline`);
    audit(null, 'application.received', 'application', a.id);
    return { reference: `APP-${a.id.slice(-6).toUpperCase()}`, job_title: j.title };
  });

  mock.get('/portal/preboarding/:token', (req) => {
    const o = findOnbByToken(req.params.token!);
    const cand = rc.cands().find((x) => x.id === o.candidate_id);
    const app = rc.apps().find((a) => a.id === o.application_id);
    const job = rc.jobs().find((j) => j.id === app?.job_id);
    return {
      candidate_name: cand?.name ?? '',
      job_title: job?.title ?? '',
      department_name: deptOf(o.department_id)?.name,
      joining_date: o.joining_date,
      clinical: o.clinical,
      status: o.status,
      personal_details: o.personal_details,
      documents: o.documents.map((d) => ({ id: d.id, label: d.label, mandatory: d.mandatory, status: d.status, file_name: d.file_name, reject_reason: d.reject_reason })),
      credentials: o.credentials.map((x) => ({ id: x.id, label: x.label, issuing_body: x.issuing_body, verification_status: x.verification_status, evidence_name: x.evidence_name, mandatory: x.mandatory })),
      tasks: rc
        .tasks()
        .filter((t) => t.onboarding_id === o.id)
        .map((t) => ({ name: t.name, due_date: t.due_date, status: t.status })),
    };
  });

  const portalWritable = (o: OnbRow) => {
    if (o.status === 'activated') throw new MockError(409, 'LINK_USED', 'Your onboarding is complete — this link is no longer active.');
  };

  mock.post('/portal/preboarding/:token/details', (req) => {
    const o = findOnbByToken(req.params.token!);
    portalWritable(o);
    const b = req.body ?? {};
    const fe: Record<string, string> = {};
    if (!b.dob || b.dob > '2008-12-31') fe.dob = 'Enter a valid date of birth (18+)';
    if (!['female', 'male', 'other'].includes(b.gender)) fe.gender = 'Required';
    if (!b.address || b.address.trim().length < 10) fe.address = 'Enter your full address';
    if (!b.emergency_contact_name) fe.emergency_contact_name = 'Required';
    if (!/^[+\d][\d\s-]{7,15}$/.test(b.emergency_contact_phone ?? '')) fe.emergency_contact_phone = 'Enter a valid phone number';
    if (Object.keys(fe).length) badRequest('Please fix the highlighted fields.', fe);
    o.personal_details = {
      dob: b.dob,
      gender: b.gender,
      blood_group: b.blood_group || undefined,
      address: b.address.trim(),
      emergency_contact_name: b.emergency_contact_name.trim(),
      emergency_contact_phone: b.emergency_contact_phone.trim(),
      emergency_contact_relation: b.emergency_contact_relation || undefined,
    };
    if (o.status === 'pre_boarding') o.status = 'in_progress';
    return { ok: true };
  });

  mock.post('/portal/preboarding/:token/documents', (req) => {
    const o = findOnbByToken(req.params.token!);
    portalWritable(o);
    const b = req.body ?? {};
    const d = o.documents.find((x) => x.id === b.document_id) ?? notFound('Document');
    if (!/\.(pdf|jpg|jpeg|png)$/i.test(b.file_name ?? '')) badRequest('Only PDF, JPG or PNG files are allowed.');
    if (d.status === 'verified') throw new MockError(409, 'INVALID_STATE', 'This document is already verified.');
    d.status = 'uploaded';
    d.file_name = b.file_name;
    d.uploaded_at = nowIso();
    d.uploaded_by = 'candidate';
    d.reject_reason = null;
    if (o.status === 'pre_boarding') o.status = 'in_progress';
    return { ok: true };
  });

  mock.post('/portal/preboarding/:token/credentials', (req) => {
    const o = findOnbByToken(req.params.token!);
    portalWritable(o);
    const b = req.body ?? {};
    const fe: Record<string, string> = {};
    if (!b.issuing_body) fe.issuing_body = 'Required';
    if (!b.number) fe.number = 'Required';
    if (!b.evidence_name || !/\.(pdf|jpg|jpeg|png)$/i.test(b.evidence_name)) fe.evidence_name = 'Upload the certificate (PDF/JPG/PNG)';
    if (b.expiry_date && b.expiry_date < today()) fe.expiry_date = 'This credential has expired';
    if (Object.keys(fe).length) badRequest('Please fix the highlighted fields.', fe);
    const cr = o.credentials.find((x) => x.id === b.credential_id);
    if (!cr) notFound('Credential');
    if (cr.verification_status === 'verified') throw new MockError(409, 'INVALID_STATE', 'This credential is already verified.');
    Object.assign(cr, {
      issuing_body: b.issuing_body,
      number: b.number,
      issue_date: b.issue_date || null,
      expiry_date: b.expiry_date || null,
      evidence_name: b.evidence_name,
      verification_status: 'pending',
      submitted_by_id: null,
      submitted_by_name: 'Candidate (pre-boarding portal)',
      reject_reason: null,
    });
    if (o.status === 'pre_boarding') o.status = 'in_progress';
    notifyRole('hr_manager', 'Credential submitted for verification', `${cr.label} — ${rc.cands().find((x) => x.id === o.candidate_id)?.name}`, `/recruitment/onboarding/${o.id}`);
    return { ok: true };
  });
}
