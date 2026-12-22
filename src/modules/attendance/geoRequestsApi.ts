/** Geo Approvals: WFH / location change / GPS issue requests (backend: /attendance/geo-requests). */
import { useQuery } from '@tanstack/react-query';
import { http } from '@/lib/http';
import { useApiMutation } from '@/lib/query';
import type { Tone } from '@/components/ui';

export type GeoRequestKind = 'wfh' | 'location_change' | 'gps_issue';
export type GeoDateStatus = 'pending' | 'approved' | 'rejected' | 'expired' | 'cancelled';
export type GeoRequestStatus = GeoDateStatus | 'partially_approved';

export interface GeoLocation {
  label: string;
  lat: number | null;
  lng: number | null;
  radius_m: number;
}

export interface GeoDecision {
  dates: string[];
  decision: 'approved' | 'rejected' | 'expired';
  by: string | null;
  at: string;
  remarks: string | null;
}

export interface GeoRequest {
  id: string;
  employee_id: string;
  employee: { id: string; name: string; employee_code: string | null; department_id: string | null } | null;
  employee_name: string | null;
  employee_code: string | null;
  department_id: string | null;
  department: string | null;
  mode: string;
  mode_label: string;
  policy_name: string | null;
  kind: GeoRequestKind;
  kind_label: string;
  dates: string[];
  date_status: Record<string, GeoDateStatus>;
  days: { date: string; status: GeoDateStatus }[];
  location: GeoLocation | null;
  requested_location: string | null;
  lat: number | null;
  lng: number | null;
  radius_m: number | null;
  reason: string;
  status: GeoRequestStatus;
  pending_count: number;
  approved_count: number;
  rejected_count: number;
  expired_count: number;
  created_at: string;
  decided_by: string | null;
  decided_by_name: string | null;
  decided_at: string | null;
  remarks: string | null;
  decisions: GeoDecision[];
  can_decide: boolean;
  can_cancel: boolean;
}

export interface GeoCounts {
  total: number;
  pending: number;
  approved: number;
  rejected: number;
  expired: number;
  cancelled: number;
}

export interface GeoRequestPage {
  items: GeoRequest[];
  total: number;
  page: number;
  page_size: number;
  counts: GeoCounts;
}

export interface GeoRequestPayload {
  kind: GeoRequestKind;
  dates: string[];
  reason: string;
  location?: { label: string; lat: number; lng: number; radius_m: number } | null;
}

export interface GeoInboxQuery {
  date?: string;
  status?: string;
  department_id?: string;
  mode?: string;
  q?: string;
  page?: number;
}

type Q = Record<string, string | number | undefined>;
const clean = (q: Q) => Object.fromEntries(Object.entries(q).filter(([, v]) => v !== undefined && v !== '' && v !== 'all'));

export const geoKeys = {
  all: ['attendance', 'geo-requests'] as const,
  inbox: (q: GeoInboxQuery) => ['attendance', 'geo-requests', 'inbox', q] as const,
  mine: (q: Q) => ['attendance', 'geo-requests', 'me', q] as const,
};

export const KIND_LABEL: Record<GeoRequestKind, string> = { wfh: 'Work From Home', location_change: 'Location Change', gps_issue: 'GPS Issue' };

export const KIND_TONE: Record<GeoRequestKind, Tone> = { wfh: 'purple', location_change: 'teal', gps_issue: 'amber' };

export const MODE_OPTIONS = [
  { value: 'office', label: 'Office' },
  { value: 'work_from_home', label: 'Work From Home' },
  { value: 'hybrid', label: 'Hybrid' },
  { value: 'anywhere', label: 'Anywhere' },
  { value: 'field', label: 'Field' },
];

export const useGeoInbox = (q: GeoInboxQuery) =>
  useQuery({
    queryKey: geoKeys.inbox(q),
    queryFn: async () => (await http.get<GeoRequestPage>('/attendance/geo-requests', { params: clean({ page_size: 20, ...q }) })).data,
    placeholderData: (p) => p,
  });

export const useMyGeoRequests = (q: { status?: string; page?: number }) =>
  useQuery({
    queryKey: geoKeys.mine(q),
    queryFn: async () => (await http.get<GeoRequestPage>('/attendance/geo-requests/me', { params: clean({ page_size: 20, ...q }) })).data,
    placeholderData: (p) => p,
  });

export const useCreateGeoRequest = (onSuccess?: (r: GeoRequest) => void) =>
  useApiMutation(async (p: GeoRequestPayload) => (await http.post<GeoRequest>('/attendance/geo-requests', p)).data, {
    success: 'Request submitted to your manager',
    invalidate: [geoKeys.all],
    onSuccess,
  });

export const useCancelGeoRequest = () =>
  useApiMutation(async (id: string) => (await http.post<GeoRequest>(`/attendance/geo-requests/${id}/cancel`)).data, {
    success: 'Request withdrawn',
    invalidate: [geoKeys.all],
  });

export const useDecideGeoRequest = (onSuccess?: (r: GeoRequest) => void) =>
  useApiMutation(
    async (p: { id: string; decision: 'approve' | 'reject'; dates?: string[]; remarks?: string }) =>
      (await http.post<GeoRequest>(`/attendance/geo-requests/${p.id}/decide`, { decision: p.decision, dates: p.dates, remarks: p.remarks || undefined })).data,
    {
      success: (r) => `Request ${r.status.replace('_', ' ')}`,
      invalidate: [geoKeys.all, ['attendance']],
      onSuccess,
    },
  );
