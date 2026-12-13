/**
 * Backend (FastAPI) record shapes for shared entities and their mappers to frontend types.
 * Used by src/api/lookups.ts and by any module api.ts that needs employee references.
 */
import { http } from '@/lib/http';
import type { Department, Designation, EmployeeRef, Facility, Grade } from './lookups';

export interface BeAddress {
  line1?: string;
  line2?: string;
  city?: string;
  state?: string;
  postal_code?: string;
  country?: string;
}

export interface BeFacility {
  id: string;
  code: string;
  name: string;
  type?: string;
  address?: BeAddress | string | null;
  timezone?: string;
  active?: boolean;
  version?: number;
}

export interface BeDepartment {
  id: string;
  facility_id: string;
  code: string;
  name: string;
  type: string;
  parent_department_id?: string | null;
  head_employee_id?: string | null;
  bed_count?: number | null;
  cost_center?: string | null;
  active?: boolean;
  headcount?: number;
  version?: number;
}

export interface BeDesignation {
  id: string;
  code: string;
  name: string;
  category: string;
  is_clinical?: boolean;
  default_role_code?: string | null;
  active?: boolean;
  version?: number;
}

export interface BeGrade {
  id: string;
  code: string;
  name: string;
  band?: string | null;
  rank: number;
  active?: boolean;
  version?: number;
}

/** Employee as returned by GET /employees (list) and /employees/{id} (detail adds more). */
export interface BeEmployee {
  id: string;
  employee_code?: string | null;
  lifecycle_state: string;
  identity: { first_name: string; middle_name?: string; last_name?: string; title?: string; dob?: string; gender?: string; blood_group?: string; nationality?: string; marital_status?: string; national_id?: string | null; photo_file_id?: string | null };
  contact?: { personal_phone?: string; official_phone?: string; personal_email?: string; official_email?: string; present_address?: BeAddress | string; permanent_address?: BeAddress | string; emergency?: { name: string; relation?: string; phone: string }[] };
  employment: { facility_id: string; department_id: string; designation_id: string; grade_id?: string; type: string; doj: string; manager_id?: string | null; probation_end?: string | null; confirmation_date?: string | null; notice_period_days?: number; work_location?: string };
  clinical?: { registration_no?: string; council?: string; specialisation?: string; qualifications?: string[] | string } | null;
  [k: string]: unknown;
}

const CLINICAL_DEPT_TYPES = new Set(['ward', 'icu', 'ot', 'emergency', 'opd', 'radiology', 'lab', 'pharmacy', 'nursing', 'medical']);
const DEPT_TYPE_LABEL: Record<string, string> = { icu: 'ICU', ot: 'OT', opd: 'opd' };

export const addressText = (a?: BeAddress | string | null) =>
  !a ? '' : typeof a === 'string' ? a : [a.line1, a.line2, a.city, a.state, a.postal_code].filter(Boolean).join(', ');

export const fromBeFacility = (f: BeFacility): Facility => ({
  id: f.id,
  code: f.code,
  name: f.name,
  type: f.type ?? 'hospital',
  address: addressText(f.address),
  timezone: f.timezone,
  status: f.active === false ? 'inactive' : 'active',
});

export const fromBeDepartment = (d: BeDepartment): Department => ({
  id: d.id,
  facility_id: d.facility_id,
  code: d.code,
  name: d.name,
  type: DEPT_TYPE_LABEL[d.type] ?? d.type,
  clinical: CLINICAL_DEPT_TYPES.has(d.type),
  head_id: d.head_employee_id ?? null,
  parent_department_id: d.parent_department_id ?? null,
  status: d.active === false ? 'inactive' : 'active',
  employee_count: d.headcount,
});

export const fromBeDesignation = (d: BeDesignation): Designation => ({
  id: d.id,
  code: d.code,
  name: d.name,
  clinical: !!d.is_clinical,
  default_role_code: d.default_role_code ?? null,
  cadre: d.category === 'non_clinical' ? 'admin' : d.category,
  status: d.active === false ? 'inactive' : 'active',
});

export const fromBeGrade = (g: BeGrade): Grade => ({
  id: g.id,
  code: g.code,
  name: g.name,
  band: g.band ?? g.code,
  rank: g.rank,
  status: g.active === false ? 'inactive' : 'active',
});

export const beFullName = (e: Pick<BeEmployee, 'identity'>) => [e.identity?.first_name, e.identity?.last_name].filter(Boolean).join(' ');

/* -------- cached name dictionaries (departments/designations) for list screens -------- */
let dictPromise: Promise<{ dept: Map<string, BeDepartment>; desig: Map<string, BeDesignation>; fac: Map<string, BeFacility>; grade: Map<string, BeGrade> }> | null = null;
let dictAt = 0;

/** id → record maps for departments, designations, facilities and grades (cached 5 minutes). */
export function orgDictionaries() {
  if (!dictPromise || Date.now() - dictAt > 5 * 60_000) {
    dictAt = Date.now();
    dictPromise = Promise.all([
      http.get<{ items: BeDepartment[] }>('/org/departments', { params: { page_size: 200 } }),
      http.get<{ items: BeDesignation[] }>('/org/designations', { params: { page_size: 200 } }),
      http.get<BeFacility[]>('/org/facilities'),
      http.get<{ items: BeGrade[] }>('/org/grades', { params: { page_size: 200 } }),
    ]).then(([d, g, f, gr]) => ({
      dept: new Map(d.data.items.map((x) => [x.id, x])),
      desig: new Map(g.data.items.map((x) => [x.id, x])),
      fac: new Map(f.data.map((x) => [x.id, x])),
      grade: new Map(gr.data.items.map((x) => [x.id, x])),
    }));
    dictPromise.catch(() => (dictPromise = null));
  }
  return dictPromise;
}

export function invalidateOrgDictionaries() {
  dictPromise = null;
}

/** Map a backend employee to the light reference shape used across modules. */
export async function toEmployeeRefs(rows: BeEmployee[]): Promise<(EmployeeRef & { status: string })[]> {
  const { dept, desig } = await orgDictionaries();
  return rows.map((e) => ({
    id: e.id,
    employee_code: e.employee_code ?? '',
    name: beFullName(e),
    department: dept.get(e.employment?.department_id)?.name,
    designation: desig.get(e.employment?.designation_id)?.name,
    photo_url: null,
    status: e.lifecycle_state,
  }));
}
