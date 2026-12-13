/**
 * Shared reference-data hooks used by every module (served by Core HR / org endpoints).
 * Use these for dropdowns instead of re-fetching per module.
 */
import { useQuery } from '@tanstack/react-query';
import { http } from '@/lib/http';
import type { Paginated } from '@/types/common';
import type { Option } from '@/components/ui';
import { viaBackend } from '@/lib/backend';
import { fromBeDepartment, fromBeDesignation, fromBeFacility, fromBeGrade, toEmployeeRefs, type BeDepartment, type BeDesignation, type BeEmployee, type BeFacility, type BeGrade } from './beShapes';

export interface Facility {
  id: string;
  code: string;
  name: string;
  type: string;
  address?: string;
  timezone?: string;
  status: 'active' | 'inactive';
  geofence?: { type: 'circle' | 'polygon'; center?: { lat: number; lng: number }; radius_m?: number; polygon?: [number, number][] };
}
export interface Department {
  id: string;
  facility_id: string;
  code: string;
  name: string;
  type: string;
  clinical: boolean;
  head_id: string | null;
  parent_department_id?: string | null;
  status: 'active' | 'inactive';
  employee_count?: number;
}
export interface Designation {
  id: string;
  code?: string;
  name: string;
  clinical: boolean;
  cadre: string;
  /** Role given automatically when an employee with this job title is activated. */
  default_role_code?: string | null;
  status?: 'active' | 'inactive';
}
export interface Grade {
  id: string;
  code: string;
  name: string;
  band: string;
  rank?: number;
  status?: 'active' | 'inactive';
}

/** Minimal employee shape for pickers and references inside other records. */
export interface EmployeeRef {
  id: string;
  employee_code: string;
  name: string;
  department?: string;
  designation?: string;
  photo_url?: string | null;
}

const long = { staleTime: 5 * 60_000 };

/*
 * Each fetcher has a mock and a real-backend implementation (see src/lib/backend.ts).
 * Backend: facilities via /org/facilities (active list), departments/designations/grades are paginated,
 * employee picker uses GET /employees (scoped) mapped to EmployeeRef.
 */
export const lookupApi = {
  facilities: () =>
    viaBackend(
      async () => (await http.get<Facility[]>('/org/facilities')).data,
      async () => (await http.get<BeFacility[]>('/org/facilities')).data.map(fromBeFacility),
    ),
  departments: (facilityId?: string) =>
    viaBackend(
      async () => (await http.get<Department[]>('/org/departments', { params: { facility_id: facilityId } })).data,
      async () =>
        (await http.get<Paginated<BeDepartment>>('/org/departments', { params: { facility_id: facilityId, page_size: 200 } })).data.items.map(fromBeDepartment),
    ),
  designations: () =>
    viaBackend(
      async () => (await http.get<Designation[]>('/org/designations')).data,
      async () => (await http.get<Paginated<BeDesignation>>('/org/designations', { params: { page_size: 200 } })).data.items.map(fromBeDesignation),
    ),
  grades: () =>
    viaBackend(
      async () => (await http.get<Grade[]>('/org/grades')).data,
      async () => (await http.get<Paginated<BeGrade>>('/org/grades', { params: { page_size: 200 } })).data.items.map(fromBeGrade),
    ),
  employeeOptions: (params: { q?: string; department_id?: string; facility_id?: string; status?: string }) =>
    viaBackend(
      async () => (await http.get<Paginated<EmployeeRef & { status: string }>>('/employees/options', { params: { page_size: 50, ...params } })).data.items,
      async () => {
        // "active" is a group of states on the screens; the API filters by the states themselves.
        const status = params.status === 'active' ? 'probation,confirmed,on_notice' : params.status ?? 'probation,confirmed,on_notice,pre_boarding';
        const { data } = await http.get<Paginated<BeEmployee>>('/employees', {
          params: { page_size: 200, q: params.q, department_id: params.department_id, facility_id: params.facility_id, status },
        });
        return toEmployeeRefs(data.items);
      },
    ),
};

export const useFacilities = () => useQuery({ queryKey: ['org', 'facilities'], queryFn: lookupApi.facilities, ...long });

export const useDepartments = (facilityId?: string) =>
  useQuery({ queryKey: ['org', 'departments', facilityId ?? 'all'], queryFn: () => lookupApi.departments(facilityId), ...long });

export const useDesignations = () => useQuery({ queryKey: ['org', 'designations'], queryFn: lookupApi.designations, ...long });

export const useGrades = () => useQuery({ queryKey: ['org', 'grades'], queryFn: lookupApi.grades, ...long });

/** Employee picker search (respects the caller's data scope server-side). */
export const useEmployeeOptions = (params: { q?: string; department_id?: string; facility_id?: string; status?: string } = {}) =>
  useQuery({ queryKey: ['employees', 'options', params], queryFn: () => lookupApi.employeeOptions(params), ...long });

export const toOptions = <T extends { id: string; name: string; code?: string }>(rows?: T[], withCode = false): Option[] =>
  (rows ?? []).map((r) => ({ value: r.id, label: withCode && r.code ? `${r.name} (${r.code})` : r.name }));

export const employeeOptions = (rows?: EmployeeRef[]): Option[] =>
  (rows ?? []).map((r) => ({ value: r.id, label: `${r.name} · ${r.employee_code}` }));
