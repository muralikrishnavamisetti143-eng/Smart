/**
 * Real-backend (FastAPI) implementation of the recruitment API, mapped to the frontend types in ./types.
 * The backend adds console read-model fields (names, counts, `can`, ui_* lists — see app/modules/recruitment/views.py);
 * this file renames/reshapes them. Used by api.ts through viaBackend(mock, backend).
 */
import { http } from '@/lib/http';
import { money } from '@/lib/backend';
import type { Paginated } from '@/types/common';
import type { EmployeeRef } from '@/api/lookups';
import {
  INTERVIEW_ROUNDS,
  FEEDBACK_CRITERIA,
  type ActivationResult,
  type Application,
  type CandidateDetail,
  type CandidateInput,
  type CredentialVerification,
  type FeedbackInput,
  type HistoryEntry,
  type Interview,
  type InterviewInput,
  type JobInput,
  type JobPosting,
  type Offer,
  type OfferInput,
  type OfferStatus,
  type OfferTemplate,
  type Onboarding,
  type OnboardingTask,
  type PersonalDetails,
  type PortalApplyInput,
  type PortalJob,
  type PortalPreboarding,
  type RecruitmentDashboard,
  type ReportResult,
  type Requisition,
  type RequisitionInput,
  type Stage,
} from './types';

type Params = Record<string, string | number | undefined>;
type Raw = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const get = async <T = Raw>(url: string, params?: Params) => (await http.get<T>(url, { params })).data;
const post = async <T = Raw>(url: string, body?: unknown) => (await http.post<T>(url, body ?? {})).data;
const patch = async <T = Raw>(url: string, body?: unknown) => (await http.patch<T>(url, body ?? {})).data;
const multipart = async <T = Raw>(url: string, fields: Record<string, string | Blob | undefined | null>) => {
  const fd = new FormData();
  Object.entries(fields).forEach(([k, v]) => {
    if (v === undefined || v === null || v === '') return;
    if (v instanceof File) fd.append(k, v, v.name);
    else fd.append(k, v as string | Blob);
  });
  return (await http.post<T>(url, fd, { headers: { 'Content-Type': 'multipart/form-data' } })).data;
};
/** Drop empty strings / undefined so optional backend fields are not sent as invalid values. */
const clean = <T extends Raw>(o: T): Partial<T> => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== '' && v !== undefined)) as Partial<T>;
const pageOf = <T>(p: Raw, fn: (x: Raw) => T): Paginated<T> => ({ items: (p.items ?? []).map(fn), total: p.total ?? 0, page: p.page ?? 1, page_size: p.page_size ?? 20 });

/* ------------------------------------------------------------------ */
/* Mappers                                                            */
/* ------------------------------------------------------------------ */

export const toRequisition = (r: Raw): Requisition => ({
  id: r.id,
  req_no: r.req_no,
  title: r.title,
  facility_id: r.facility_id,
  facility_name: r.facility_name,
  department_id: r.department_id,
  department_name: r.department_name,
  designation_id: r.designation_id,
  designation_name: r.designation_name,
  grade_id: r.grade_id ?? null,
  grade_code: r.grade_code ?? null,
  employment_type: r.employment_type,
  headcount: r.headcount,
  filled_count: r.filled_count ?? r.hired_count ?? 0,
  target_date: r.target_date ?? null,
  justification: r.justification ?? '',
  clinical: !!r.clinical,
  required_credentials: r.required_credentials ?? [],
  budget: r.ui_budget ?? { sanctioned: 0, current: 0, in_pipeline: 0, requested: r.headcount, over_budget: false },
  over_budget_reason: r.over_budget_reason ?? r.override_justification ?? null,
  requested_by: (r.requested_by_ref as EmployeeRef) ?? null,
  status: r.status,
  approval_id: r.workflow_instance_id ?? null,
  decision_comment: r.decision_comment ?? null,
  decided_by_name: r.decided_by_name ?? null,
  job_ids: r.job_ids ?? [],
  history: (r.history ?? []) as HistoryEntry[],
  created_at: r.created_at,
  updated_at: r.updated_at ?? r.created_at,
  can: r.can ?? { edit: false, submit: false, review: false, approve: false, publish: false, close: false },
});

const emptyCounts = (): Record<Stage, number> => ({ applied: 0, screened: 0, interview: 0, selected: 0, offer: 0, hired: 0 });

export const toJob = (j: Raw): JobPosting => ({
  id: j.id,
  slug: j.slug,
  requisition_id: j.requisition_id,
  req_no: j.req_no ?? undefined,
  title: j.title,
  description: j.description ?? '',
  requirements: j.requirements ?? '',
  location: j.location ?? '',
  facility_id: j.facility_id,
  department_id: j.department_id,
  department_name: j.department_name,
  employment_type: j.employment_type ?? j.type ?? 'permanent',
  channels: j.channels ?? [],
  visibility: j.visibility,
  status: j.status,
  published_at: j.published_at ?? null,
  closing_at: j.closing_at ?? null,
  headcount: j.headcount ?? 1,
  application_count: j.application_count ?? 0,
  stage_counts: { ...emptyCounts(), ...(j.stage_counts ?? {}) },
  created_at: j.created_at,
});

export const toApplication = (a: Raw): Application => ({
  id: a.id,
  candidate_id: a.candidate_id,
  candidate: a.candidate ?? { id: a.candidate_id, name: a.candidate_name ?? 'Unknown' },
  job_id: a.job_id,
  job_title: a.job_title ?? '—',
  department_name: a.department_name,
  stage: (a.pipeline_stage ?? a.stage) as Stage,
  status: a.status,
  source: a.source ?? '',
  submitted_at: a.submitted_at,
  stage_entered_at: a.stage_entered_at ?? a.submitted_at,
  version: a.version ?? 1,
  flags: a.flags ?? { duplicate: false, rehire: !!a.rehire },
  close_reason: a.close_reason ?? a.closed_reason ?? null,
  interviews_total: a.interviews_total ?? 0,
  feedback_pending: a.feedback_pending ?? 0,
  offer_status: (a.offer_status as OfferStatus) ?? null,
  history: a.history ?? [],
});

export const toInterview = (i: Raw): Interview => ({
  id: i.id,
  application_id: i.application_id,
  candidate_id: i.candidate_id ?? '',
  candidate_name: i.candidate_name ?? 'Unknown',
  job_title: i.job_title ?? '—',
  round: typeof i.round === 'string' ? i.round : i.title ?? `Round ${i.round}`,
  interviewers: i.interviewers ?? [],
  scheduled_at: i.scheduled_at,
  duration_min: i.duration_min ?? i.duration_minutes ?? 60,
  mode: i.mode,
  location: i.location ?? null,
  meeting_link: i.meeting_link ?? null,
  status: i.status,
  feedback: i.feedback ?? [],
  feedback_pending: i.feedback_pending ?? [],
  average_score: i.average_score ?? null,
  my_feedback_due: !!i.my_feedback_due,
  is_my_interview: !!i.is_my_interview,
});

export const toOffer = (o: Raw): Offer => ({
  id: o.id,
  application_id: o.application_id,
  candidate_id: o.candidate_id,
  candidate_name: o.candidate_name ?? 'Unknown',
  job_title: o.job_title ?? o.role ?? '—',
  designation: o.designation ?? o.role ?? '',
  department_name: o.department_name,
  ctc: money(o.ctc),
  joining_date: o.joining_date,
  template_id: o.template_id,
  letter: o.letter ?? o.letter_text ?? '',
  status: (o.ui_status ?? o.status) as OfferStatus,
  version: o.version ?? o.revision ?? 1,
  sent_at: o.sent_at ?? o.created_at,
  responded_at: o.responded_at ?? null,
  decline_reason: o.decline_reason ?? null,
  onboarding_id: o.onboarding_id ?? null,
  created_by_name: o.created_by_name ?? undefined,
});

export const toOnboarding = (o: Raw): Onboarding => ({
  id: o.id,
  candidate_id: o.candidate_id,
  application_id: o.application_id,
  offer_id: o.offer_id,
  candidate_name: o.candidate_name ?? 'Unknown',
  email: o.email ?? o.candidate_email ?? '',
  phone: o.phone ?? '',
  job_title: o.job_title ?? '—',
  designation_id: o.designation_id,
  designation_name: o.designation_name,
  department_id: o.department_id,
  department_name: o.department_name,
  facility_id: o.facility_id,
  employment_type: o.employment_type,
  grade_id: o.grade_id ?? null,
  reporting_manager_id: o.reporting_manager_id ?? o.manager_id ?? null,
  joining_date: o.joining_date ?? o.doj,
  clinical: !!o.clinical,
  status: o.ui_status ?? (o.status === 'activated' ? 'activated' : 'pre_boarding'),
  preboarding_token: o.preboarding_token ?? '',
  preboarding_link_sent_at: o.preboarding_link_sent_at ?? null,
  personal_details: (o.personal_details as PersonalDetails) ?? null,
  documents: o.ui_documents ?? [],
  credentials: (o.ui_credentials ?? []) as CredentialVerification[],
  tasks: (o.ui_tasks ?? []) as OnboardingTask[],
  background_check: o.background_check ?? { status: 'not_started', provider: null, remarks: null },
  gate: o.gate ?? { passed: false, missing: [] },
  progress: o.progress ?? 0,
  employee_id: o.employee_id ?? null,
  employee_code: o.employee_code ?? null,
  activated_at: o.activated_at ?? null,
  created_at: o.created_at,
});

/* ------------------------------------------------------------------ */
/* Backend calls                                                      */
/* ------------------------------------------------------------------ */

const REPORT_KEYS: Record<string, string> = {
  funnel: 'funnel',
  source: 'source-effectiveness',
  time_to_hire: 'time-to-hire',
  offers: 'offers',
  rejections: 'rejections',
  requisitions: 'open-requisitions',
};
const col = (key: string, label: string) => ({ key, label });
const pct = (v: unknown) => (v === null || v === undefined ? '—' : `${v}%`);

function toReport(key: string, r: Raw): ReportResult {
  const rows: Raw[] = r.rows ?? [];
  switch (key) {
    case 'funnel':
      return {
        key,
        title: `Pipeline funnel (${r.total_applications ?? 0} applications · ${r.rejected ?? 0} rejected · ${r.withdrawn ?? 0} withdrawn)`,
        columns: [col('stage', 'Stage'), col('reached', 'Reached'), col('current', 'Currently at'), col('drop_off', 'Drop-off'), col('conversion', 'Conversion from previous')],
        rows: (r.stages ?? []).map((s: Raw) => ({ stage: s.stage, reached: s.reached, current: s.current, drop_off: s.drop_off, conversion: pct(s.conversion_from_previous) })),
      };
    case 'source':
      return {
        key,
        title: 'Source effectiveness',
        columns: [col('source', 'Source'), col('applications', 'Applications'), col('interviewed', 'Interviewed'), col('offers', 'Offers'), col('hired', 'Hired'), col('hire_rate', 'Hire rate')],
        rows: rows.map((x) => ({ source: String(x.source).replace(/_/g, ' '), applications: x.applications, interviewed: x.interviewed, offers: x.offered, hired: x.hired, hire_rate: pct(x.hire_rate) })),
      };
    case 'time_to_hire':
      return {
        key,
        title: `Time to hire (average ${r.summary?.days_application_to_hire?.average ?? '—'} days from application)`,
        columns: [col('candidate', 'Candidate'), col('role', 'Role'), col('days_from_requisition', 'Days (req → hire)'), col('days_from_application', 'Days (apply → hire)'), col('days_posting', 'Days (posting → hire)'), col('days_activation', 'Days (req → activation)')],
        rows: rows.map((x) => ({ candidate: x.candidate_name, role: x.job_title, days_from_requisition: x.days_requisition_to_hire, days_from_application: x.days_application_to_hire, days_posting: x.days_posting_to_hire, days_activation: x.days_requisition_to_activation })),
      };
    case 'offers':
      return {
        key,
        title: 'Offer acceptance',
        columns: [col('role', 'Role'), col('sent', 'Sent'), col('accepted', 'Accepted'), col('declined', 'Declined'), col('pending', 'Pending'), col('acceptance_rate', 'Acceptance rate')],
        rows: rows.map((x) => ({ ...x, acceptance_rate: pct(x.acceptance_rate) })),
      };
    case 'rejections':
      return {
        key,
        title: 'Rejection & withdrawal reasons',
        columns: [col('candidate', 'Candidate'), col('job', 'Job'), col('outcome', 'Outcome'), col('stage', 'Stage'), col('reason', 'Reason')],
        rows: rows.map((x) => ({ candidate: x.candidate, job: x.job, outcome: x.outcome, stage: x.stage, reason: x.reason ?? '' })),
      };
    default:
      return {
        key,
        title: 'Open requisitions',
        columns: [col('title', 'Title'), col('department', 'Department'), col('status', 'Status'), col('headcount', 'Headcount'), col('filled', 'Filled'), col('ageing_days', 'Ageing (days)'), col('sanctioned', 'Sanctioned'), col('over_budget', 'Over budget')],
        rows: rows.map((x) => ({ title: x.title, department: x.department, status: x.status, headcount: x.headcount, filled: x.filled, ageing_days: x.ageing_days, sanctioned: x.sanctioned, over_budget: x.over_budget ? 'Yes' : 'No' })),
      };
  }
}

const reqBody = (d: Partial<RequisitionInput>) =>
  clean({
    title: d.title,
    facility_id: d.facility_id,
    department_id: d.department_id,
    designation_id: d.designation_id,
    grade_id: d.grade_id,
    employment_type: d.employment_type,
    headcount: d.headcount !== undefined ? Number(d.headcount) : undefined,
    target_date: d.target_date,
    justification: d.justification,
    required_credentials: d.required_credentials,
    override_justification: d.over_budget_reason,
  });

const offerBody = (d: OfferInput) => ({
  template_id: d.template_id || undefined,
  ctc: d.ctc,
  joining_date: d.joining_date,
  terms: clean({ designation_title: d.designation, notes: d.terms }),
});

const getRequisition = async (id: string) => toRequisition(await get(`/requisitions/${id}`));
const getJob = async (id: string) => toJob(await get(`/jobs/${id}`));
const getApplication = async (id: string) => toApplication(await get(`/applications/${id}`));
const getOffer = async (id: string) => toOffer(await get(`/offers/${id}`));
const getOnboarding = async (id: string) => toOnboarding(await get(`/onboarding/${id}`));

export const beRec = {
  dashboard: async (): Promise<RecruitmentDashboard> => {
    const d = await get('/recruitment/dashboard');
    return { ...(d as RecruitmentDashboard), upcoming_interviews: (d.upcoming_interviews ?? []).map(toInterview), recent_applications: (d.recent_applications ?? []).map(toApplication) };
  },

  /* requisitions */
  requisitions: async (params: Params) => pageOf(await get('/requisitions', { sort: '-created_at', ...params }), toRequisition),
  requisition: getRequisition,
  budgetCheck: async (department_id: string, designation_id: string | undefined, headcount: number, exclude_id?: string): Promise<Requisition['budget']> => {
    if (!designation_id) return { sanctioned: 0, current: 0, in_pipeline: 0, requested: headcount, over_budget: false };
    const b = await get('/requisitions/budget-check', { department_id, designation_id, headcount, exclude_id });
    return { sanctioned: b.sanctioned ?? 0, current: b.current, in_pipeline: b.in_pipeline, requested: b.requested, over_budget: !!b.over_budget };
  },
  saveRequisition: async (v: { id?: string; data: RequisitionInput }) => {
    const r = v.id ? await patch(`/requisitions/${v.id}`, reqBody(v.data)) : await post('/requisitions', reqBody(v.data));
    return getRequisition(r.id);
  },
  requisitionAction: async (v: { id: string; action: 'submit' | 'review' | 'approve' | 'reject' | 'close'; comment?: string; override_reason?: string; reason?: string; over_budget_reason?: string }) => {
    if (v.action === 'submit') await post(`/requisitions/${v.id}/submit`, clean({ override_justification: v.over_budget_reason }));
    else if (v.action === 'review') await post(`/requisitions/${v.id}/review`);
    else if (v.action === 'approve') await post(`/requisitions/${v.id}/approve`, clean({ approve: true, comment: v.comment, override_reason: v.override_reason }));
    else if (v.action === 'reject') await post(`/requisitions/${v.id}/approve`, { approve: false, comment: v.comment ?? v.reason });
    else await post(`/requisitions/${v.id}/close`, { reason: v.reason ?? v.comment });
    return getRequisition(v.id);
  },

  /* jobs */
  jobs: async (params: Params) => pageOf(await get('/jobs', { sort: '-created_at', ...params }), toJob),
  job: getJob,
  createJob: async (v: JobInput) => toJob(await post('/jobs', clean({ ...v }))),
  updateJob: async (v: { id: string; data: Partial<JobInput> }) => {
    await patch(`/jobs/${v.id}`, clean({ ...v.data, requisition_id: undefined }));
    return getJob(v.id);
  },
  publishJob: async (id: string) => {
    await post(`/jobs/${id}/publish`);
    return getJob(id);
  },
  closeJob: async (id: string) => {
    await patch(`/jobs/${id}/close`);
    return getJob(id);
  },

  /* applications / candidates */
  applications: async (params: Params) => {
    const { q, ...rest } = params;
    const page = pageOf(await get('/applications', { page_size: 200, ...rest }), toApplication);
    if (!q) return page;
    const needle = String(q).toLowerCase();
    const items = page.items.filter((a) => [a.candidate.name, a.candidate.email, a.candidate.phone].some((s) => s?.toLowerCase().includes(needle)));
    return { ...page, items, total: items.length };
  },
  moveStage: async (v: { id: string; to_stage: Stage | 'rejected' | 'withdrawn'; reason?: string; version?: number; note?: string }) => {
    await patch(`/applications/${v.id}/stage`, clean({ stage: v.to_stage, reason: v.reason ?? v.note, version: v.version }));
    return getApplication(v.id);
  },
  candidates: async (params: Params) =>
    pageOf(await get('/candidates', { sort: '-created_at', ...params }), (c) => ({
      id: c.id,
      name: c.name,
      email: c.email,
      phone: c.phone ?? '',
      source: c.source ?? '',
      current_role: c.current_role ?? undefined,
      experience_years: c.experience_years ?? undefined,
      rating: c.rating ?? null,
      duplicate_of: null,
      prior_employee_id: c.prior_employee_id ?? null,
      created_at: c.created_at,
      latest_application: c.latest_application ? toApplication(c.latest_application) : null,
      application_count: c.application_count ?? 0,
    })),
  candidate: async (id: string): Promise<CandidateDetail> => {
    const c = await get(`/candidates/${id}`);
    return {
      id: c.id,
      name: c.name,
      email: c.email,
      phone: c.phone ?? '',
      source: c.source ?? '',
      current_role: c.current_role ?? undefined,
      experience_years: c.experience_years ?? undefined,
      skills: c.skills ?? [],
      resume_file_name: c.resume_file_name ?? null,
      consent_version: c.consent_version ?? null,
      consent_at: c.consent_at ?? null,
      prior_employee_id: c.prior_employee_id ?? null,
      duplicate_of: null,
      rating: c.rating ?? null,
      notes: c.notes ?? [],
      credentials: c.credentials ?? undefined,
      background_check: c.background_check ?? null,
      restricted: !!c.restricted,
      created_at: c.created_at,
      applications: (c.ui_applications ?? []).map(toApplication),
      interviews: (c.interviews ?? []).map(toInterview),
      offers: (c.offers ?? []).map(toOffer),
      timeline: c.timeline ?? [],
    };
  },
  addCandidate: async (v: CandidateInput & { resume?: File | null }): Promise<Application> => {
    let appId: string;
    let candId: string;
    try {
      const r = await post('/candidates', clean({ name: v.name, email: v.email, phone: v.phone, source: v.source || 'referral', job_id: v.job_id, current_role: v.current_role, experience_years: v.experience_years }));
      appId = r.application?.id;
      candId = r.id;
    } catch (e) {
      const err = e as { response?: { data?: { error?: { code?: string; details?: { candidate_id?: string } } } } };
      const existing = err.response?.data?.error?.details?.candidate_id;
      if (!v.force || err.response?.data?.error?.code !== 'DUPLICATE_CANDIDATE' || !existing) throw e;
      const a = await post('/applications', { candidate_id: existing, job_id: v.job_id, source: v.source || 'referral' });
      appId = a.id;
      candId = existing;
    }
    if (v.resume) await multipart(`/candidates/${candId}/resume`, { file: v.resume }).catch(() => undefined);
    return getApplication(appId);
  },
  addNote: async (v: { id: string; text: string }) => post(`/candidates/${v.id}/notes`, { text: v.text }),
  rateCandidate: async (v: { id: string; rating: number }) => patch(`/candidates/${v.id}`, { rating: v.rating }),

  /* interviews */
  interviews: async (params: Params) => pageOf(await get('/interviews', { page_size: 100, ...params }), toInterview),
  scheduleInterview: async (v: { application_id: string; data: InterviewInput }) => {
    const idx = (INTERVIEW_ROUNDS as readonly string[]).indexOf(v.data.round);
    const iv = await post(`/applications/${v.application_id}/interviews`, clean({
      round: idx >= 0 ? idx + 1 : 1,
      title: v.data.round,
      interviewer_ids: v.data.interviewer_ids,
      scheduled_at: new Date(v.data.scheduled_at).toISOString(),
      duration_minutes: Number(v.data.duration_min) || 45,
      mode: v.data.mode,
      location: v.data.location,
      meeting_link: v.data.meeting_link,
      criteria: FEEDBACK_CRITERIA.map((c) => c.key),
    }));
    return (await beRec.interviews({ application_id: v.application_id })).items.find((i) => i.id === iv.id) ?? toInterview(iv);
  },
  updateInterview: async (v: { id: string; status?: string; scheduled_at?: string }) => {
    const iv = await patch(`/interviews/${v.id}`, clean({ status: v.status, scheduled_at: v.scheduled_at }));
    return (await beRec.interviews({ application_id: iv.application_id })).items.find((i) => i.id === v.id) ?? toInterview(iv);
  },
  submitFeedback: async (v: { id: string; data: FeedbackInput }) => {
    const iv = await post(`/interviews/${v.id}/feedback`, v.data);
    return (await beRec.interviews({ application_id: iv.application_id })).items.find((i) => i.id === v.id) ?? toInterview(iv);
  },

  /* offers */
  offers: async (params: Params) => pageOf(await get('/offers', params), toOffer),
  offerTemplates: async () => get<OfferTemplate[]>('/offer-templates'),
  previewOffer: async (application_id: string, data: OfferInput) => {
    const r = await post('/offers/preview', { application_id, ...offerBody(data) });
    return { letter: r.letter as string };
  },
  sendOffer: async (v: { application_id: string; data: OfferInput; revise_offer_id?: string }) => {
    if (v.revise_offer_id) return getOffer((await post(`/offers/${v.revise_offer_id}/revise`, offerBody(v.data))).id);
    const o = await post(`/applications/${v.application_id}/offer`, offerBody(v.data));
    if (o.status === 'draft' || o.status === 'approved') await post(`/offers/${o.id}/send`);
    return getOffer(o.id);
  },
  offerResponse: async (v: { id: string; action: 'accept' | 'decline'; reason?: string }) => {
    await post(`/offers/${v.id}/${v.action}`, clean({ reason: v.reason }));
    return getOffer(v.id);
  },

  /* onboarding */
  onboardingList: async (params: Params) => {
    const { q, status, ...rest } = params;
    const beStatus = status ? String(status).split(',').map((s) => (s === 'activated' ? 'activated' : 'preboarding')).join(',') : undefined;
    const page = pageOf(await get('/onboarding', { page_size: 100, ...rest, status: beStatus }), toOnboarding);
    let items = page.items;
    if (status) items = items.filter((o) => String(status).split(',').includes(o.status));
    if (q) items = items.filter((o) => `${o.candidate_name} ${o.job_title}`.toLowerCase().includes(String(q).toLowerCase()));
    return { ...page, items, total: status || q ? items.length : page.total };
  },
  onboarding: getOnboarding,
  startOnboarding: async (offer_id: string) => {
    const ob = await post('/onboarding', { offer_id });
    await post(`/onboarding/${ob.id}/preboarding-link`).catch(() => undefined);
    return getOnboarding(ob.id);
  },
  sendPreboardingLink: async (id: string) => {
    await post(`/onboarding/${id}/preboarding-link`);
    return getOnboarding(id);
  },
  addTask: async (v: { id: string; data: { name: string; category: OnboardingTask['category']; owner_team: string; owner_id?: string; due_date: string; mandatory: boolean } }) => {
    const t = await post(`/onboarding/${v.id}/tasks`, clean({ name: v.data.name, category: v.data.category, owner_team: v.data.owner_team, owner_employee_id: v.data.owner_id, due_date: v.data.due_date, mandatory: v.data.mandatory }));
    return (await getOnboarding(v.id)).tasks.find((x) => x.id === t.id) as OnboardingTask;
  },
  updateTask: async (v: { id: string; status: OnboardingTask['status'] }) => {
    const t = await patch(`/onboarding-tasks/${v.id}`, { status: { pending: 'open', in_progress: 'in_progress', completed: 'done' }[v.status] });
    return { ...t, status: v.status } as unknown as OnboardingTask;
  },
  documentAction: async (v: { id: string; docId: string; action: 'upload' | 'verify' | 'reject'; file_name?: string; reason?: string; file?: File | null }) => {
    if (v.action === 'upload') {
      if (!v.file) throw new Error('Choose a file to upload');
      await multipart(`/onboarding/${v.id}/documents`, { document_type: v.docId, file: v.file });
    } else await patch(`/onboarding/${v.id}/documents/${v.docId}`, clean({ action: v.action, reason: v.reason }));
    return getOnboarding(v.id);
  },
  submitCredential: async (v: {
    id: string;
    data: { credential_id?: string; type: string; label: string; issuing_body: string; number: string; issue_date?: string; expiry_date?: string; evidence_name: string; mandatory?: boolean };
    file?: File | null;
  }) => {
    const d = v.data;
    const type = d.credential_id?.startsWith('req:') ? d.credential_id.slice(4) : d.type || 'certification';
    const cred = await post(`/onboarding/${v.id}/credentials`, clean({ type, name: d.label, issuing_body: d.issuing_body, number: d.number, issue_date: d.issue_date, expiry_date: d.expiry_date, mandatory: d.mandatory }));
    if (v.file) await multipart(`/onboarding/${v.id}/credentials/${cred.id}/evidence`, { file: v.file });
    return getOnboarding(v.id);
  },
  verifyCredential: async (v: { id: string; credential_id: string; status: 'verified' | 'rejected'; reason?: string; method?: string }) => {
    // The console's confirmation states the verifier checked the issuing body's register → primary source confirmed.
    await post(`/onboarding/${v.id}/credentials/verify`, clean({ credential_id: v.credential_id, decision: v.status, remarks: v.reason, primary_source_confirmed: v.status === 'verified' }));
    return getOnboarding(v.id);
  },
  backgroundCheck: async (v: { id: string; status: string; provider?: string; remarks?: string }) => {
    await patch(`/onboarding/${v.id}/background-check`, clean({ status: v.status, provider: v.provider, remarks: v.remarks }));
    return getOnboarding(v.id);
  },
  activate: async (id: string): Promise<ActivationResult> => {
    const r = await post(`/onboarding/${id}/activate`);
    const ob = await get(`/onboarding/${id}`).catch(() => null);
    return { employee_id: r.employee_id, employee_code: r.employee_code, name: ob?.candidate_name ?? '' };
  },

  /* reports */
  report: async (key: string, params: Params) => toReport(key, await get(`/recruitment/reports/${REPORT_KEYS[key] ?? key}`, clean({ date_from: params.from, date_to: params.to }) as Params)),
  logReportExport: async (key: string) => post(`/recruitment/reports/${REPORT_KEYS[key] ?? key}/export`),

  /* public portal (unauthenticated) */
  portalJobs: async (params: Params) => {
    const r = await get('/portal/jobs', params);
    return { ...pageOf(r, toPortalJob), facets: r.facets ?? { departments: [], facilities: [] } };
  },
  portalJob: async (slug: string) => toPortalJob(await get(`/portal/jobs/${slug}`)),
  apply: async (jobId: string, data: PortalApplyInput, resume?: File | null) => {
    if (!resume) throw new Error('Upload your resume');
    const r = await multipart(`/portal/jobs/${jobId}/apply`, {
      name: data.name,
      email: data.email,
      phone: data.phone,
      source: data.source,
      cover_note: data.cover_note,
      consent: String(!!data.consent),
      consent_version: data.consent_version,
      resume,
    });
    return { reference: r.reference as string, job_title: (r.job_title as string) ?? '' };
  },
  preboarding: async (token: string): Promise<PortalPreboarding> => {
    const p = await get(`/portal/preboarding/${token}`);
    return {
      candidate_name: p.candidate_name,
      job_title: p.job_title ?? '',
      department_name: p.department_name,
      joining_date: p.joining_date,
      clinical: !!p.clinical,
      status: p.ui_status ?? 'pre_boarding',
      personal_details: p.personal_details ?? null,
      documents: p.document_items ?? [],
      credentials: p.credential_items ?? [],
      tasks: p.tasks ?? [],
    };
  },
  preboardingDetails: async (token: string, d: PersonalDetails) =>
    (
      await http.put(`/portal/preboarding/${token}/form`, {
        identity: clean({ dob: d.dob, gender: d.gender, blood_group: d.blood_group }),
        contact: { present_address: { line1: d.address }, emergency: [clean({ name: d.emergency_contact_name, relationship: d.emergency_contact_relation, phone: d.emergency_contact_phone })] },
      })
    ).data,
  preboardingDocument: async (token: string, document_id: string, file?: File | null) => {
    if (!file) throw new Error('Choose a file to upload');
    return multipart(`/portal/preboarding/${token}/documents`, { document_type: document_id, file });
  },
  preboardingCredential: async (
    token: string,
    d: { credential_id: string; issuing_body: string; number: string; issue_date?: string; expiry_date?: string; evidence_name: string },
    file?: File | null,
  ) => multipart(`/portal/preboarding/${token}/credentials`, { credential_id: d.credential_id, issuing_body: d.issuing_body, number: d.number, issue_date: d.issue_date, expiry_date: d.expiry_date, evidence: file ?? undefined }),
};

function toPortalJob(j: Raw): PortalJob & { department_id?: string; facility_id?: string } {
  return {
    id: j.id,
    slug: j.slug,
    title: j.title,
    description: j.description ?? '',
    requirements: j.requirements ?? '',
    location: j.location ?? '',
    department_name: j.department_name ?? j.department,
    employment_type: j.employment_type ?? 'permanent',
    published_at: j.published_at ?? null,
    closing_at: j.closing_at ?? null,
    privacy_notice: j.privacy_notice,
    department_id: j.department_id,
    facility_id: j.facility_id,
  };
}
