import { useQuery } from '@tanstack/react-query';
import { http } from '@/lib/http';
import { useApiMutation } from '@/lib/query';
import { viaBackend } from '@/lib/backend';
import type { Paginated } from '@/types/common';
import { beRec } from './be';
import type {
  ActivationResult,
  Application,
  CandidateDetail,
  CandidateInput,
  FeedbackInput,
  Interview,
  InterviewInput,
  JobInput,
  JobPosting,
  Offer,
  OfferInput,
  OfferTemplate,
  Onboarding,
  OnboardingTask,
  PersonalDetails,
  PortalApplyInput,
  PortalJob,
  PortalPreboarding,
  RecruitmentDashboard,
  ReportResult,
  Requisition,
  RequisitionInput,
  Stage,
} from './types';

type Params = Record<string, string | number | undefined>;

const get = async <T>(url: string, params?: Params) => (await http.get<T>(url, { params })).data;
const post = async <T>(url: string, body?: unknown) => (await http.post<T>(url, body ?? {})).data;
const patch = async <T>(url: string, body?: unknown) => (await http.patch<T>(url, body ?? {})).data;

export const rk = {
  all: ['recruitment'] as const,
  dashboard: ['recruitment', 'dashboard'] as const,
  reqs: ['recruitment', 'requisitions'] as const,
  jobs: ['recruitment', 'jobs'] as const,
  apps: ['recruitment', 'applications'] as const,
  cands: ['recruitment', 'candidates'] as const,
  ints: ['recruitment', 'interviews'] as const,
  offers: ['recruitment', 'offers'] as const,
  onb: ['recruitment', 'onboarding'] as const,
  reports: ['recruitment', 'reports'] as const,
};

/* ---------- Dashboard ---------- */
export const useRecruitmentDashboard = () =>
  useQuery({ queryKey: rk.dashboard, queryFn: () => viaBackend(() => get<RecruitmentDashboard>('/recruitment/dashboard'), beRec.dashboard) });

/* ---------- Requisitions ---------- */
export const useRequisitions = (params: Params = {}) =>
  useQuery({
    queryKey: [...rk.reqs, 'list', params],
    queryFn: () => viaBackend(() => get<Paginated<Requisition>>('/requisitions', params), () => beRec.requisitions(params)),
  });
export const useRequisition = (id?: string) =>
  useQuery({ queryKey: [...rk.reqs, id], queryFn: () => viaBackend(() => get<Requisition>(`/requisitions/${id}`), () => beRec.requisition(id!)), enabled: !!id });
/** Budget indicator vs sanctioned headcount. The backend budgets per department + designation (pass designation_id). */
export const useBudgetCheck = (department_id?: string, headcount?: number, exclude_id?: string, designation_id?: string) =>
  useQuery({
    queryKey: [...rk.reqs, 'budget', department_id, headcount, exclude_id, designation_id],
    queryFn: () =>
      viaBackend(
        () => get<Requisition['budget']>('/requisitions/budget-check', { department_id, headcount, exclude_id }),
        () => beRec.budgetCheck(department_id!, designation_id, headcount!, exclude_id),
      ),
    enabled: !!department_id && !!headcount && headcount > 0,
  });

const reqInvalidate = [rk.reqs, rk.dashboard, ['approvals']];
export const useSaveRequisition = () =>
  useApiMutation(
    (v: { id?: string; data: RequisitionInput }) =>
      viaBackend(() => (v.id ? patch<Requisition>(`/requisitions/${v.id}`, v.data) : post<Requisition>('/requisitions', v.data)), () => beRec.saveRequisition(v)),
    {
      success: 'Requisition saved',
      invalidate: reqInvalidate,
    },
  );
export const useRequisitionAction = () =>
  useApiMutation(
    (v: { id: string; action: 'submit' | 'review' | 'approve' | 'reject' | 'close'; comment?: string; override_reason?: string; reason?: string; over_budget_reason?: string }) =>
      viaBackend(() => post<Requisition>(`/requisitions/${v.id}/${v.action}`, v), () => beRec.requisitionAction(v)),
    {
      success: (r) => `Requisition ${r.req_no} — ${r.status.replace('_', ' ')}`,
      invalidate: reqInvalidate,
      silentError: true,
    },
  );

/* ---------- Jobs ---------- */
export const useJobs = (params: Params = {}) =>
  useQuery({ queryKey: [...rk.jobs, 'list', params], queryFn: () => viaBackend(() => get<Paginated<JobPosting>>('/jobs', params), () => beRec.jobs(params)) });
export const useJob = (id?: string) =>
  useQuery({ queryKey: [...rk.jobs, id], queryFn: () => viaBackend(() => get<JobPosting>(`/jobs/${id}`), () => beRec.job(id!)), enabled: !!id });
export const useCreateJob = () =>
  useApiMutation((v: JobInput) => viaBackend(() => post<JobPosting>('/jobs', v), () => beRec.createJob(v)), {
    success: 'Job posting created as draft',
    invalidate: [rk.jobs, rk.reqs],
    silentError: true,
  });
export const useUpdateJob = () =>
  useApiMutation((v: { id: string; data: Partial<JobInput> }) => viaBackend(() => patch<JobPosting>(`/jobs/${v.id}`, v.data), () => beRec.updateJob(v)), {
    success: 'Job posting updated',
    invalidate: [rk.jobs],
  });
export const usePublishJob = () =>
  useApiMutation((id: string) => viaBackend(() => post<JobPosting>(`/jobs/${id}/publish`), () => beRec.publishJob(id)), {
    success: 'Job published',
    invalidate: [rk.jobs, rk.reqs, rk.dashboard],
  });
export const useCloseJob = () =>
  useApiMutation((id: string) => viaBackend(() => patch<JobPosting>(`/jobs/${id}/close`), () => beRec.closeJob(id)), {
    success: 'Job posting closed',
    invalidate: [rk.jobs, rk.dashboard],
  });

/* ---------- Applications / candidates ---------- */
export const useApplications = (params: Params = {}, enabled = true) =>
  useQuery({
    queryKey: [...rk.apps, params],
    queryFn: () => viaBackend(() => get<Paginated<Application>>('/applications', params), () => beRec.applications(params)),
    enabled,
  });

export const useMoveStage = () =>
  useApiMutation(
    (v: { id: string; to_stage: Stage | 'rejected' | 'withdrawn'; reason?: string; version?: number; note?: string }) =>
      viaBackend(() => patch<Application>(`/applications/${v.id}/stage`, v), () => beRec.moveStage(v)),
    {
      success: (a) => (a.status === 'active' ? `${a.candidate.name} moved to ${a.stage}` : `${a.candidate.name} — ${a.status}`),
      invalidate: [rk.apps, rk.cands, rk.jobs, rk.dashboard, rk.ints],
      silentError: true,
    },
  );

export interface CandidateListRow {
  id: string;
  name: string;
  email: string;
  phone: string;
  source: string;
  current_role?: string;
  experience_years?: number;
  rating?: number | null;
  duplicate_of?: string | null;
  prior_employee_id?: string | null;
  created_at: string;
  latest_application: Application | null;
  application_count: number;
}
export const useCandidates = (params: Params = {}) =>
  useQuery({
    queryKey: [...rk.cands, 'list', params],
    queryFn: () => viaBackend(() => get<Paginated<CandidateListRow>>('/candidates', params), () => beRec.candidates(params) as Promise<Paginated<CandidateListRow>>),
  });
export const useCandidate = (id?: string) =>
  useQuery({ queryKey: [...rk.cands, id], queryFn: () => viaBackend(() => get<CandidateDetail>(`/candidates/${id}`), () => beRec.candidate(id!)), enabled: !!id });
/** `resume` (the file) is uploaded to the backend; the mock only records the file name. */
export const useAddCandidate = () =>
  useApiMutation(
    (v: CandidateInput & { resume?: File | null }) =>
      viaBackend(() => post<Application>('/candidates', { ...v, resume: undefined }), () => beRec.addCandidate(v)),
    { success: 'Candidate added to pipeline', invalidate: [rk.apps, rk.cands, rk.jobs], silentError: true },
  );
export const useAddNote = () =>
  useApiMutation((v: { id: string; text: string }) => viaBackend(() => post(`/candidates/${v.id}/notes`, { text: v.text }), () => beRec.addNote(v)), {
    success: 'Note added',
    invalidate: [rk.cands],
  });
export const useRateCandidate = () =>
  useApiMutation((v: { id: string; rating: number }) => viaBackend(() => patch(`/candidates/${v.id}`, { rating: v.rating }), () => beRec.rateCandidate(v)), {
    success: 'Rating saved',
    invalidate: [rk.cands, rk.apps],
  });

/* ---------- Interviews ---------- */
export const useInterviews = (params: Params = {}) =>
  useQuery({ queryKey: [...rk.ints, params], queryFn: () => viaBackend(() => get<Paginated<Interview>>('/interviews', params), () => beRec.interviews(params)) });
export const useScheduleInterview = () =>
  useApiMutation(
    (v: { application_id: string; data: InterviewInput }) =>
      viaBackend(() => post<Interview>(`/applications/${v.application_id}/interviews`, v.data), () => beRec.scheduleInterview(v)),
    {
      success: 'Interview scheduled — invites sent',
      invalidate: [rk.ints, rk.apps, rk.cands, rk.dashboard],
      silentError: true,
    },
  );
export const useUpdateInterview = () =>
  useApiMutation((v: { id: string; status?: string; scheduled_at?: string }) => viaBackend(() => patch<Interview>(`/interviews/${v.id}`, v), () => beRec.updateInterview(v)), {
    success: 'Interview updated',
    invalidate: [rk.ints, rk.apps, rk.cands],
  });
export const useSubmitFeedback = () =>
  useApiMutation((v: { id: string; data: FeedbackInput }) => viaBackend(() => post<Interview>(`/interviews/${v.id}/feedback`, v.data), () => beRec.submitFeedback(v)), {
    success: 'Feedback submitted',
    invalidate: [rk.ints, rk.apps, rk.cands],
    silentError: true,
  });

/* ---------- Offers ---------- */
export const useOffers = (params: Params = {}) =>
  useQuery({ queryKey: [...rk.offers, params], queryFn: () => viaBackend(() => get<Paginated<Offer>>('/offers', params), () => beRec.offers(params)) });
export const useOfferTemplates = (enabled = true) =>
  useQuery({
    queryKey: [...rk.offers, 'templates'],
    queryFn: () => viaBackend(() => get<OfferTemplate[]>('/offer-templates'), beRec.offerTemplates),
    staleTime: 5 * 60_000,
    enabled,
  });
export const previewOffer = (application_id: string, data: OfferInput) =>
  viaBackend(() => post<{ letter: string }>('/offers/preview', { application_id, ...data }), () => beRec.previewOffer(application_id, data));
export const useSendOffer = () =>
  useApiMutation(
    (v: { application_id: string; data: OfferInput; revise_offer_id?: string }) =>
      viaBackend(
        () => (v.revise_offer_id ? post<Offer>(`/offers/${v.revise_offer_id}/revise`, v.data) : post<Offer>(`/applications/${v.application_id}/offer`, v.data)),
        () => beRec.sendOffer(v),
      ),
    {
      success: (o) => `Offer v${o.version} sent to ${o.candidate_name}`,
      invalidate: [rk.offers, rk.apps, rk.cands, rk.dashboard],
      silentError: true,
    },
  );
export const useOfferResponse = () =>
  useApiMutation(
    (v: { id: string; action: 'accept' | 'decline'; reason?: string }) =>
      viaBackend(() => post<Offer>(`/offers/${v.id}/${v.action}`, { reason: v.reason }), () => beRec.offerResponse(v)),
    {
      success: (o) => `Offer ${o.status}`,
      invalidate: [rk.offers, rk.apps, rk.cands, rk.dashboard, rk.onb],
    },
  );

/* ---------- Onboarding ---------- */
export const useOnboardingList = (params: Params = {}) =>
  useQuery({
    queryKey: [...rk.onb, 'list', params],
    queryFn: () => viaBackend(() => get<Paginated<Onboarding>>('/onboarding', params), () => beRec.onboardingList(params)),
  });
export const useOnboarding = (id?: string) =>
  useQuery({ queryKey: [...rk.onb, id], queryFn: () => viaBackend(() => get<Onboarding>(`/onboarding/${id}`), () => beRec.onboarding(id!)), enabled: !!id });
const onbInv = [rk.onb, rk.dashboard];
export const useStartOnboarding = () =>
  useApiMutation((offer_id: string) => viaBackend(() => post<Onboarding>('/onboarding', { offer_id }), () => beRec.startOnboarding(offer_id)), {
    success: 'Onboarding started — pre-boarding link sent',
    invalidate: [...onbInv, rk.offers],
  });
export const useSendPreboardingLink = () =>
  useApiMutation((id: string) => viaBackend(() => post<Onboarding>(`/onboarding/${id}/send-link`), () => beRec.sendPreboardingLink(id)), {
    success: 'Pre-boarding link re-sent',
    invalidate: onbInv,
  });
export const useAddTask = () =>
  useApiMutation(
    (v: { id: string; data: { name: string; category: OnboardingTask['category']; owner_team: string; owner_id?: string; due_date: string; mandatory: boolean } }) =>
      viaBackend(() => post<OnboardingTask>(`/onboarding/${v.id}/tasks`, v.data), () => beRec.addTask(v)),
    { success: 'Task added', invalidate: onbInv },
  );
export const useUpdateTask = () =>
  useApiMutation((v: { id: string; status: OnboardingTask['status'] }) => viaBackend(() => patch<OnboardingTask>(`/onboarding-tasks/${v.id}`, { status: v.status }), () => beRec.updateTask(v)), {
    success: 'Task updated',
    invalidate: onbInv,
  });
/** `file` is the uploaded document (backend); the mock only records `file_name`. */
export const useDocumentAction = () =>
  useApiMutation(
    (v: { id: string; docId: string; action: 'upload' | 'verify' | 'reject'; file_name?: string; reason?: string; file?: File | null }) =>
      viaBackend(() => patch<Onboarding>(`/onboarding/${v.id}/documents/${v.docId}`, { ...v, file: undefined }), () => beRec.documentAction(v)),
    { success: 'Document updated', invalidate: onbInv },
  );
export const useSubmitCredential = () =>
  useApiMutation(
    (v: {
      id: string;
      data: { credential_id?: string; type: string; label: string; issuing_body: string; number: string; issue_date?: string; expiry_date?: string; evidence_name: string; mandatory?: boolean };
      file?: File | null;
    }) => viaBackend(() => post<Onboarding>(`/onboarding/${v.id}/credentials`, v.data), () => beRec.submitCredential(v)),
    { success: 'Credential submitted for verification', invalidate: onbInv },
  );
export const useVerifyCredential = () =>
  useApiMutation(
    (v: { id: string; credential_id: string; status: 'verified' | 'rejected'; reason?: string; method?: string }) =>
      viaBackend(() => post<Onboarding>(`/onboarding/${v.id}/credentials/verify`, v), () => beRec.verifyCredential(v)),
    {
      success: 'Verification recorded',
      invalidate: onbInv,
    },
  );
export const useBackgroundCheck = () =>
  useApiMutation(
    (v: { id: string; status: string; provider?: string; remarks?: string }) =>
      viaBackend(() => patch<Onboarding>(`/onboarding/${v.id}/background-check`, v), () => beRec.backgroundCheck(v)),
    {
      success: 'Background check updated',
      invalidate: onbInv,
    },
  );
export const useActivate = () =>
  useApiMutation((id: string) => viaBackend(() => post<ActivationResult>(`/onboarding/${id}/activate`), () => beRec.activate(id)), {
    invalidate: [...onbInv, rk.apps, rk.reqs, rk.jobs, ['employees']],
    silentError: true,
  });

/* ---------- Reports ---------- */
export const useReport = (key: string, params: Params = {}) =>
  useQuery({
    queryKey: [...rk.reports, key, params],
    queryFn: () => viaBackend(() => get<ReportResult>(`/recruitment/reports/${key}`, params), () => beRec.report(key, params)),
  });
export const logReportExport = (key: string) => viaBackend(() => post(`/recruitment/reports/${key}/export`), () => beRec.logReportExport(key));

/* ---------- Public portal (no login) ---------- */
export interface PortalJobList extends Paginated<PortalJob & { department_id?: string; facility_id?: string }> {
  facets: { departments: { id?: string; name?: string }[]; facilities: { id?: string; name?: string }[] };
}
export const usePortalJobs = (params: Params) =>
  useQuery({
    queryKey: ['portal', 'jobs', params],
    queryFn: () => viaBackend(() => get<PortalJobList>('/portal/jobs', { page_size: 50, ...params }), () => beRec.portalJobs({ page_size: 50, ...params }) as Promise<PortalJobList>),
  });
/** Whose careers page this is (`?company=` or the default company). */
export const usePortalCompany = () =>
  useQuery({ queryKey: ['portal', 'company'], queryFn: () => viaBackend(async () => ({ name: 'City General Hospital' }), () => get<{ name: string }>('/company/public')), staleTime: Infinity, retry: false });
export const usePortalJob = (slug?: string) =>
  useQuery({ queryKey: ['portal', 'job', slug], queryFn: () => viaBackend(() => get<PortalJob>(`/portal/jobs/${slug}`), () => beRec.portalJob(slug!)), enabled: !!slug, retry: false });
/** The backend needs the resume file itself (multipart); the mock only takes its name/size. */
export const applyToJob = (jobId: string, data: PortalApplyInput, resume?: File | null) =>
  viaBackend(() => post<{ reference: string; job_title: string }>(`/portal/jobs/${jobId}/apply`, data), () => beRec.apply(jobId, data, resume));

export const usePreboarding = (token?: string) =>
  useQuery({
    queryKey: ['portal', 'preboarding', token],
    queryFn: () => viaBackend(() => get<PortalPreboarding>(`/portal/preboarding/${token}`), () => beRec.preboarding(token!)),
    enabled: !!token,
    retry: false,
  });
export const submitPreboardingDetails = (token: string, data: PersonalDetails) =>
  viaBackend(() => post(`/portal/preboarding/${token}/details`, data), () => beRec.preboardingDetails(token, data));
export const uploadPreboardingDocument = (token: string, document_id: string, file_name: string, file?: File | null) =>
  viaBackend(() => post(`/portal/preboarding/${token}/documents`, { document_id, file_name }), () => beRec.preboardingDocument(token, document_id, file));
export const submitPreboardingCredential = (
  token: string,
  data: { credential_id: string; issuing_body: string; number: string; issue_date?: string; expiry_date?: string; evidence_name: string },
  file?: File | null,
) => viaBackend(() => post(`/portal/preboarding/${token}/credentials`, data), () => beRec.preboardingCredential(token, data, file));
