/** Geo Policies API (backend: /attendance/geo-policies). Real backend only. */
import { useQuery } from '@tanstack/react-query';
import { http } from '@/lib/http';
import { useApiMutation } from '@/lib/query';

export type GeoPolicyMode = 'office' | 'work_from_home' | 'hybrid' | 'anywhere' | 'field';
export type PunchRule = 'inside_only' | 'anywhere';
export type DeviceRule = 'mobile' | 'web' | 'both';

export interface GeoPolicyConfig {
  location_ids: string[];
  punch_in_rule: PunchRule;
  punch_out_rule: PunchRule;
  device: DeviceRule;
  gps_accuracy_m: number;
  auto_punch_out: { enabled: boolean; outside_minutes: number };
  hybrid: { office_days: number[] } | null;
  home_radius_m: number;
  allow_outside_with_flag: boolean;
}

export interface GeoPolicyVersion {
  version: number;
  status: 'draft' | 'published';
  effective_from: string;
  config: GeoPolicyConfig;
  published_at: string | null;
  published_by: string | null;
  updated_at?: string | null;
}

export interface GeoPolicyLocation {
  id: string;
  name: string;
  radius_m: number | null;
}

export interface GeoPolicySummary {
  id: string;
  name: string;
  description: string | null;
  mode: GeoPolicyMode;
  mode_label: string;
  status: 'active' | 'inactive';
  current_version: number | null;
  draft_version: number | null;
  version_label: string;
  effective_from: string | null;
  employee_count: number;
  locations: GeoPolicyLocation[];
}

export interface GeoPolicyDetail extends GeoPolicySummary {
  current: GeoPolicyVersion | null;
  draft: GeoPolicyVersion | null;
  versions: GeoPolicyVersion[];
  /** Every fence referenced by any version. */
  fences: (GeoPolicyLocation & { type: string; shape_type: string; center: { lat: number; lng: number } | null; active: boolean })[];
}

export interface GeoPolicyInput {
  name: string;
  description: string | null;
  mode: GeoPolicyMode;
  effective_from: string;
  config: GeoPolicyConfig;
}

export const MODE_INFO: Record<GeoPolicyMode, { label: string; features: string[] }> = {
  office: { label: 'Office', features: ['Punch inside the office geo-fence', 'One or more office locations', 'Auto punch-out when leaving the area'] },
  work_from_home: { label: 'Work From Home', features: ["Punch at the employee's registered home", 'Home radius set by the policy', 'Mobile and/or web punching'] },
  hybrid: { label: 'Hybrid', features: ['Office days use office locations', 'Other days use the home location', 'Choose the office days of the week'] },
  anywhere: { label: 'Anywhere', features: ['Punch from any location', 'Location is still recorded', 'Out-of-office time is reported'] },
  field: { label: 'Field', features: ['Punch within assigned field zones', 'Several zones per policy', 'Suited to field and outreach staff'] },
};

export const DEFAULT_CONFIG: GeoPolicyConfig = {
  location_ids: [],
  punch_in_rule: 'inside_only',
  punch_out_rule: 'anywhere',
  device: 'both',
  gps_accuracy_m: 100,
  auto_punch_out: { enabled: false, outside_minutes: 30 },
  hybrid: null,
  home_radius_m: 150,
  allow_outside_with_flag: false,
};

const keys = {
  all: ['geo-policies'] as const,
  one: (id: string) => ['geo-policies', id] as const,
};

export const useGeoPolicies = () => useQuery({ queryKey: keys.all, queryFn: async () => (await http.get<GeoPolicySummary[]>('/attendance/geo-policies')).data });

export const useGeoPolicy = (id: string | undefined) =>
  useQuery({ queryKey: keys.one(id ?? ''), enabled: !!id, queryFn: async () => (await http.get<GeoPolicyDetail>(`/attendance/geo-policies/${id}`)).data });

/** Create (new) or save the draft (existing). `publish` publishes the draft right after saving it. */
export const useSaveGeoPolicy = (onSuccess?: (p: GeoPolicyDetail) => void) =>
  useApiMutation(
    async (p: { id?: string; data: GeoPolicyInput; publish: boolean }) => {
      const { mode, ...rest } = p.data;
      const saved = p.id
        ? (await http.put<GeoPolicyDetail>(`/attendance/geo-policies/${p.id}/draft`, rest)).data
        : (await http.post<GeoPolicyDetail>('/attendance/geo-policies', { ...rest, mode })).data;
      return p.publish ? (await http.post<GeoPolicyDetail>(`/attendance/geo-policies/${saved.id}/publish`, {})).data : saved;
    },
    { success: (d) => (d.draft_version ? `Draft v${d.draft_version} saved` : `Published v${d.current_version}`), invalidate: [keys.all], onSuccess },
  );

export const useDeleteGeoPolicy = (onSuccess?: () => void) =>
  useApiMutation(async (id: string) => (await http.delete(`/attendance/geo-policies/${id}`)).data, { success: 'Geo policy deleted', invalidate: [keys.all], onSuccess });
