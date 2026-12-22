/**
 * Employee onboarding requests (HR → invite link → joiner fills the form → HR approves into Core HR).
 * Backend: app/modules/hr_onboarding (contract section D).
 */
import { useQuery } from '@tanstack/react-query';
import { toast } from 'sonner';
import { http } from '@/lib/http';
import { useApiMutation } from '@/lib/query';

export type OnboardingStatus = 'pending' | 'submitted' | 'approved' | 'rejected' | 'cancelled';
export const ONBOARDING_STATUSES: OnboardingStatus[] = ['pending', 'submitted', 'approved', 'rejected', 'cancelled'];
export const ONB_STATUS_TONE: Record<OnboardingStatus, 'amber' | 'blue' | 'green' | 'red' | 'gray'> = {
  pending: 'amber',
  submitted: 'blue',
  approved: 'green',
  rejected: 'red',
  cancelled: 'gray',
};
export const ONB_STATUS_LABEL: Record<OnboardingStatus, string> = {
  pending: 'Pending',
  submitted: 'Submitted',
  approved: 'Approved',
  rejected: 'Rejected',
  cancelled: 'Cancelled',
};

export interface OnboardingRequest {
  id: string;
  first_name: string;
  last_name?: string | null;
  name: string;
  email: string;
  dob?: string | null;
  gender?: string | null;
  job_title?: string | null;
  work_location?: string | null;
  facility_id?: string | null;
  department_id?: string | null;
  designation_id?: string | null;
  doj?: string | null;
  message?: string | null;
  status: OnboardingStatus;
  link?: string | null;
  created_at?: string | null;
  submitted_at?: string | null;
  employee_id?: string | null;
  reject_reason?: string | null;
}

export interface JoinerAddress {
  line1?: string;
  line2?: string;
  city?: string;
  state?: string;
  postal_code?: string;
}

/** The joiner's form (also what HR sees, with bank/statutory numbers masked). */
export interface JoinerForm {
  identity: {
    first_name?: string;
    middle_name?: string;
    last_name?: string;
    dob?: string;
    gender?: string;
    marital_status?: string;
    father_name?: string;
    mother_name?: string;
    blood_group?: string;
  };
  contact: { personal_phone?: string; personal_email?: string; address?: JoinerAddress };
  emergency: { name?: string; relationship?: string; phone?: string };
  bank: { ifsc?: string; bank_name?: string; branch?: string; account_holder_name?: string; account_number?: string };
  statutory: { pan?: string; aadhaar?: string; uan?: string; esi_no?: string };
}

export interface OnboardingRequestDetail extends OnboardingRequest {
  form?: Partial<JoinerForm> | null;
}

export interface OnboardingList {
  items: OnboardingRequest[];
  total: number;
  counts: Record<OnboardingStatus, number>;
}

export interface OnboardingCreate {
  first_name: string;
  last_name?: string;
  email: string;
  dob?: string;
  gender?: string;
  job_title?: string;
  designation_id?: string;
  facility_id?: string;
  department_id?: string;
  doj?: string;
  message?: string;
}

export interface OnboardingApprove {
  facility_id: string;
  department_id: string;
  designation_id: string;
  grade_id: string;
  type: string;
  doj: string;
  manager_id?: string;
}

export interface PublicOnboarding {
  company?: { name?: string | null; logo?: string | null } | null;
  status: OnboardingStatus;
  first_name?: string;
  last_name?: string | null;
  name?: string;
  email?: string;
  job_title?: string | null;
  work_location?: string | null;
  doj?: string | null;
  form?: Partial<JoinerForm> | null;
  // Some backends nest the basics under `request`.
  request?: Partial<OnboardingRequest> | null;
}

const ROOT = '/onboarding-requests';

export const onbKeys = {
  all: ['hr-onboarding'] as const,
  list: (p: object) => ['hr-onboarding', 'list', p] as const,
  detail: (id: string) => ['hr-onboarding', 'detail', id] as const,
  public: (token: string) => ['hr-onboarding', 'public', token] as const,
};

/** Drop empty strings so optional fields go out as "not given". */
export function compact<T extends object>(o: T): Partial<T> {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== '' && v !== undefined && v !== null)) as Partial<T>;
}

export const onboardingApi = {
  list: async (p: { q?: string; status?: string; page: number; page_size: number }) =>
    (await http.get<OnboardingList>(ROOT, { params: compact(p) })).data,
  get: async (id: string) => (await http.get<OnboardingRequestDetail>(`${ROOT}/${id}`)).data,
  create: async (body: OnboardingCreate) => (await http.post<OnboardingRequest>(ROOT, compact(body))).data,
  resend: async (id: string) => (await http.post<OnboardingRequest>(`${ROOT}/${id}/resend`)).data,
  cancel: async (id: string) => (await http.post<OnboardingRequest>(`${ROOT}/${id}/cancel`)).data,
  reject: async (id: string, reason: string) => (await http.post<OnboardingRequest>(`${ROOT}/${id}/reject`, { reason })).data,
  approve: async (id: string, body: OnboardingApprove) => (await http.post<{ employee_id: string }>(`${ROOT}/${id}/approve`, compact(body))).data,
};

export const useOnboardingRequests = (p: { q?: string; status?: string; page: number; page_size: number }) =>
  useQuery({ queryKey: onbKeys.list(p), queryFn: () => onboardingApi.list(p), placeholderData: (prev) => prev });

export const useOnboardingRequest = (id?: string) =>
  useQuery({ queryKey: onbKeys.detail(id ?? ''), queryFn: () => onboardingApi.get(id!), enabled: !!id });

export const useCreateOnboardingRequest = (onSuccess?: (r: OnboardingRequest) => void) =>
  useApiMutation(onboardingApi.create, { success: 'Onboarding request sent', invalidate: [onbKeys.all], onSuccess });

export const useResendOnboarding = () =>
  useApiMutation((id: string) => onboardingApi.resend(id), { success: 'Invite sent again', invalidate: [onbKeys.all] });

export const useCancelOnboarding = (onSuccess?: () => void) =>
  useApiMutation((id: string) => onboardingApi.cancel(id), { success: 'Request cancelled', invalidate: [onbKeys.all], onSuccess });

export const useRejectOnboarding = (onSuccess?: () => void) =>
  useApiMutation((v: { id: string; reason: string }) => onboardingApi.reject(v.id, v.reason), { success: 'Request rejected', invalidate: [onbKeys.all], onSuccess });

export const useApproveOnboarding = (onSuccess?: (r: { employee_id: string }) => void) =>
  useApiMutation((v: { id: string; body: OnboardingApprove }) => onboardingApi.approve(v.id, v.body), {
    success: 'Approved — employee created',
    invalidate: [onbKeys.all, ['employees']],
    onSuccess,
  });

/** Full invite link (the API may return a relative path, an absolute URL, or nothing). */
export function inviteLink(r: Pick<OnboardingRequest, 'link'>): string | null {
  if (!r.link) return null;
  if (/^https?:\/\//i.test(r.link)) return r.link;
  return `${window.location.origin}${r.link.startsWith('/') ? '' : '/'}${r.link}`;
}

export async function copyText(text: string) {
  try {
    await navigator.clipboard.writeText(text);
    toast.success('Link copied');
  } catch {
    window.prompt('Copy this link', text);
  }
}

/* ---- public (no login) ------------------------------------------------------------------------ */

/**
 * Public calls carry the company code from the link (`/join/<token>?c=<code>`) so the API opens the right
 * company's data even when the browser has no session; without it the API resolves the company from the token.
 */
function publicConfig(company?: string | null) {
  return company ? { headers: { 'X-Company': company }, params: { company } } : undefined;
}

export const publicOnboardingApi = {
  get: async (token: string, company?: string | null) =>
    (await http.get<PublicOnboarding>(`/public/onboarding/${encodeURIComponent(token)}`, publicConfig(company))).data,
  save: async (token: string, body: JoinerForm & { submit: boolean }, company?: string | null) =>
    (await http.put<PublicOnboarding>(`/public/onboarding/${encodeURIComponent(token)}`, body, publicConfig(company))).data,
};

export const usePublicOnboarding = (token?: string, company?: string | null) =>
  useQuery({
    queryKey: onbKeys.public(token ?? ''),
    queryFn: () => publicOnboardingApi.get(token!, company),
    enabled: !!token,
    retry: false,
    refetchOnWindowFocus: false,
  });

export const GENDER_OPTIONS = [
  { value: 'male', label: 'Male' },
  { value: 'female', label: 'Female' },
  { value: 'other', label: 'Other' },
];
export const MARITAL_OPTIONS = [
  { value: 'unmarried', label: 'Unmarried' },
  { value: 'married', label: 'Married' },
  { value: 'divorced', label: 'Divorced' },
  { value: 'widowed', label: 'Widowed' },
];
export const BLOOD_GROUPS = ['A+', 'A-', 'B+', 'B-', 'O+', 'O-', 'AB+', 'AB-'].map((b) => ({ value: b, label: b }));
