import type { OneTimeLogin } from '@/components/OneTimeLoginModal';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { http, idempotencyKey } from '@/lib/http';
import { mapPage, viaBackend, type BePage } from '@/lib/backend';
import { invalidateOrgDictionaries, orgDictionaries, type BeEmployee } from '@/api/beShapes';
import type { ListParams, Paginated } from '@/types/common';
import type { ChangeRequest, EmployeeDetail, EmployeeFormValues, EmployeeListItem, HistoryEvent, ImportResult, LifecycleAction, OrgChartNode } from './types';
import {
  blockerText,
  fetchDetail,
  toBeChanges,
  toChangeRequest,
  toChartNode,
  toCreateBody,
  toDetail,
  toHistory,
  toImportResult,
  toListItem,
  toPatchBody,
  type BeChangeRequest,
  type BeChartNode,
  type BeEmployeeDetail,
  type BeHistory,
  type BeImportReport,
} from './be';

export const coreKeys = {
  employees: ['employees'] as const,
  list: (p: ListParams) => ['employees', 'list', p] as const,
  detail: (id: string) => ['employees', 'detail', id] as const,
  history: (id: string) => ['employees', 'history', id] as const,
  stats: ['employees', 'stats'] as const,
  me: ['employees', 'me'] as const,
  changeRequests: (status: string) => ['change-requests', status] as const,
  myChangeRequests: (id: string) => ['change-requests', 'employee', id] as const,
  chart: (facility?: string) => ['org', 'chart', facility ?? 'all'] as const,
  activation: (id: string) => ['employees', 'activation', id] as const,
};

export type EmployeeStats = { total: number; clinical: number; probation: number; on_notice: number; suspended: number; pre_boarding: number; probation_due_soon: number; pending_change_requests: number };

/* ---------------- backend param translation ---------------- */

const CURRENT_STAFF = 'pre_boarding,probation,confirmed,on_notice,suspended';
const SORT_FIELD: Record<string, string> = { full_name: 'identity.first_name', date_of_joining: 'employment.doj', employee_code: 'employee_code' };

function beListParams(p: ListParams) {
  const desc = typeof p.sort === 'string' && p.sort.startsWith('-');
  const key = typeof p.sort === 'string' ? p.sort.replace(/^-/, '') : 'full_name';
  return {
    q: p.q || undefined,
    facility_id: p.facility || undefined,
    department_id: p.department || undefined,
    designation_id: p.designation || undefined,
    type: p.type || undefined,
    status: p.status || CURRENT_STAFF,
    sort: `${desc ? '-' : ''}${SORT_FIELD[key] ?? 'identity.first_name'}`,
    page: p.page,
    page_size: p.page_size,
  };
}

async function beEmployeePage(p: ListParams): Promise<Paginated<EmployeeListItem>> {
  const [{ data }, d] = await Promise.all([http.get<BePage<BeEmployee>>('/employees', { params: beListParams(p) }), orgDictionaries()]);
  return mapPage(data, (e) => toListItem(e, d));
}

/* ---------------- fetchers ---------------- */

export const coreFetch = {
  list: (p: ListParams) =>
    viaBackend(
      async () => (await http.get<Paginated<EmployeeListItem>>('/employees', { params: p })).data,
      () => beEmployeePage(p),
    ),
  detail: (id: string) =>
    viaBackend(
      async () => (await http.get<EmployeeDetail>(`/employees/${id}`)).data,
      () => fetchDetail(`/employees/${id}`),
    ),
  me: () =>
    viaBackend(
      async () => (await http.get<EmployeeDetail>('/employees/me')).data,
      () => fetchDetail('/employees/me'),
    ),
  history: (id: string) =>
    viaBackend(
      async () => (await http.get<HistoryEvent[]>(`/employees/${id}/history`)).data,
      async () => {
        const [{ data }, sched, d] = await Promise.all([
          http.get<BePage<BeHistory>>(`/employees/${id}/history`, { params: { page_size: 200 } }),
          http.get<{ id: string; employee_id: string; action: string; effective_date: string; status: string; data?: Record<string, unknown>; created_at: string }[]>(`/employees/${id}/scheduled-changes`),
          orgDictionaries(),
        ]);
        const upcoming = sched.data
          .filter((s) => s.status === 'scheduled')
          .map((s) =>
            toHistory(
              { id: s.id, employee_id: s.employee_id, event_type: s.action, from: null, to: s.data ? Object.fromEntries(Object.entries(s.data).filter(([k]) => /_id$/.test(k))) : null, effective_date: s.effective_date, reason: (s.data?.reason as string) ?? null, actor_name: '', timestamp: s.created_at },
              d,
              'scheduled',
            ),
          );
        return [...upcoming, ...data.items.map((h) => toHistory(h, d))];
      },
    ),
  activationCheck: (id: string) =>
    viaBackend(
      async () => (await http.get<{ ready: boolean; missing: string[] }>(`/employees/${id}/activation-check`)).data,
      // Backend returns activation_blockers on the employee detail (pre-boarding only) — reuse it.
      async () => {
        const { data } = await http.get<BeEmployeeDetail>(`/employees/${id}`);
        const missing = (data.activation_blockers ?? []).map(blockerText);
        return { ready: data.lifecycle_state === 'pre_boarding' && missing.length === 0, missing };
      },
    ),
  changeRequests: (status: string) =>
    viaBackend(
      async () => (await http.get<Paginated<ChangeRequest>>('/change-requests', { params: { status, page_size: 100 } })).data,
      async () => mapPage((await http.get<BePage<BeChangeRequest>>('/change-requests', { params: { status, page_size: 100 } })).data, toChangeRequest),
    ),
  myChangeRequests: (employeeId: string) =>
    viaBackend(
      async () => (await http.get<ChangeRequest[]>(`/employees/${employeeId}/change-requests`)).data,
      async () => (await http.get<BeChangeRequest[]>(`/employees/${employeeId}/change-requests`)).data.map(toChangeRequest),
    ),
  orgChart: (facilityId?: string) =>
    viaBackend(
      async () => (await http.get<OrgChartNode[]>('/org/chart', { params: { facility_id: facilityId } })).data,
      async () => {
        const [{ data }, d] = await Promise.all([http.get<BeChartNode[]>('/org/chart', { params: { facility_id: facilityId } }), orgDictionaries()]);
        return data.map((n) => toChartNode(n, d));
      },
    ),
  // Same path and shape on both sides.
  stats: async () => (await http.get<EmployeeStats>('/employees/stats')).data,
};

/* ---------------- hooks ---------------- */

export const useEmployees = (p: ListParams) => useQuery({ queryKey: coreKeys.list(p), queryFn: () => coreFetch.list(p), placeholderData: keepPreviousData });

export const useEmployee = (id?: string) => useQuery({ queryKey: coreKeys.detail(id ?? ''), queryFn: () => coreFetch.detail(id!), enabled: !!id });

export const useMyEmployee = () => useQuery({ queryKey: coreKeys.me, queryFn: coreFetch.me });

export const useEmployeeHistory = (id?: string) => useQuery({ queryKey: coreKeys.history(id ?? ''), queryFn: () => coreFetch.history(id!), enabled: !!id });

export const useEmployeeStats = (enabled = true) => useQuery({ queryKey: coreKeys.stats, enabled, queryFn: coreFetch.stats });

export const useActivationCheck = (id: string, enabled: boolean) => useQuery({ queryKey: coreKeys.activation(id), enabled, queryFn: () => coreFetch.activationCheck(id) });

export const useChangeRequests = (status: string) => useQuery({ queryKey: coreKeys.changeRequests(status), queryFn: () => coreFetch.changeRequests(status) });

export const useMyChangeRequests = (employeeId?: string) =>
  useQuery({ queryKey: coreKeys.myChangeRequests(employeeId ?? ''), enabled: !!employeeId, queryFn: () => coreFetch.myChangeRequests(employeeId!) });

export const useOrgChart = (facilityId?: string) => useQuery({ queryKey: coreKeys.chart(facilityId), queryFn: () => coreFetch.orgChart(facilityId) });

export const useImportTemplate = () => useQuery({ queryKey: ['employees', 'import-template'], queryFn: () => coreApi.importTemplate(), staleTime: 5 * 60_000 });

/* ---------------- import helpers (mock path parses the CSV in the browser; backend takes the file) ---------------- */

const MOCK_IMPORT_COLUMNS = ['first_name', 'last_name', 'dob', 'gender', 'phone', 'email', 'national_id', 'department_code', 'designation', 'grade', 'employment_type', 'date_of_joining'];
const MOCK_IMPORT_SAMPLE = [
  MOCK_IMPORT_COLUMNS.join(','),
  'Asha,Menon,1994-05-12,female,+91 9845011111,asha.m@mail.example,,ICU,Staff Nurse,N2,permanent,2027-01-04',
  'Rohit,Shetty,1990-11-02,male,+91 9845022222,,,LAB,Lab Technician,T1,contract,2027-01-04',
  'Meena,,1992-01-20,female,+91 9845033333,,,XYZ,Staff Nurse,N2,permanent,2027-01-04',
].join('\n');

function parseCsv(text: string): Record<string, string>[] {
  const lines = text.split(/\r?\n/).filter((l) => l.trim());
  if (lines.length < 2) return [];
  const split = (l: string) => {
    const out: string[] = [];
    let cur = '';
    let q = false;
    for (const ch of l) {
      if (ch === '"') q = !q;
      else if (ch === ',' && !q) {
        out.push(cur);
        cur = '';
      } else cur += ch;
    }
    out.push(cur);
    return out.map((s) => s.trim());
  };
  const header = split(lines[0]!).map((h) => h.toLowerCase());
  return lines.slice(1).map((l) => {
    const cells = split(l);
    return Object.fromEntries(header.map((h, i) => [h, cells[i] ?? '']));
  });
}

/* ---------------- org master data ---------------- */

export type MasterKind = 'department' | 'designation' | 'grade';
const ORG_PATH: Record<MasterKind, string> = { department: '/org/departments', designation: '/org/designations', grade: '/org/grades' };
const codeFrom = (name: string) => name.toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 20) || 'NEW';

/** Frontend master form values → backend DepartmentIn / DesignationIn / GradeIn (create) or *Patch (edit). */
function toBeMaster(kind: MasterKind, v: Record<string, any>, isEdit: boolean) {
  const opt = (x: unknown) => (x === '' || x === undefined ? undefined : x);
  if (kind === 'department')
    return isEdit
      ? { name: v.name, type: String(v.type ?? 'other').toLowerCase(), parent_department_id: opt(v.parent_department_id), head_employee_id: opt(v.head_id) }
      : { name: v.name, code: v.code, facility_id: v.facility_id, type: String(v.type ?? 'ward').toLowerCase(), parent_department_id: opt(v.parent_department_id), head_employee_id: opt(v.head_id) };
  if (kind === 'designation')
    return isEdit
      ? { name: v.name, category: v.cadre ?? 'admin', is_clinical: !!v.clinical }
      : { name: v.name, code: v.code || codeFrom(v.name), category: v.cadre ?? 'admin', is_clinical: !!v.clinical };
  return isEdit
    ? { name: v.name, band: opt(v.band), rank: v.rank === '' || v.rank === undefined ? undefined : Number(v.rank) }
    : { name: v.name, code: v.code, band: opt(v.band), rank: Number(v.rank) || 0 };
}

export const orgApi = {
  saveMaster: (kind: MasterKind, record: { id?: string } | undefined, v: Record<string, any>) =>
    viaBackend(
      async () => (record?.id ? (await http.patch(`${ORG_PATH[kind]}/${record.id}`, v)).data : (await http.post(ORG_PATH[kind], v)).data),
      async () => {
        const body = toBeMaster(kind, v, !!record?.id);
        const res = record?.id ? (await http.patch(`${ORG_PATH[kind]}/${record.id}`, body)).data : (await http.post(ORG_PATH[kind], body)).data;
        invalidateOrgDictionaries();
        return res;
      },
    ),
  setStatus: (kind: MasterKind, id: string, status: 'active' | 'inactive') =>
    viaBackend(
      async () => (await http.patch(`${ORG_PATH[kind]}/${id}`, { status })).data,
      async () => {
        const res = (await http.patch(`${ORG_PATH[kind]}/${id}`, { active: status === 'active' })).data;
        invalidateOrgDictionaries();
        return res;
      },
    ),
};

/* ---------------- mutations ---------------- */

export type LifecycleResult = { status: 'applied' | 'scheduled' | 'pending_approval'; employee?: EmployeeDetail };

export const coreApi = {
  create: (values: EmployeeFormValues, overrideReason?: string) =>
    viaBackend(
      async () => {
        const body: Record<string, unknown> = { ...values };
        Object.keys(body).forEach((k) => body[k] === '' && delete body[k]);
        if (overrideReason) body.duplicate_override_reason = overrideReason;
        return (await http.post<EmployeeDetail>('/employees', body, { headers: { 'Idempotency-Key': idempotencyKey() } })).data;
      },
      async () => {
        const { data } = await http.post<BeEmployeeDetail>('/employees', toCreateBody(values, overrideReason), { headers: { 'Idempotency-Key': idempotencyKey() } });
        return toDetail(data, await orgDictionaries());
      },
    ),
  update: (id: string, values: EmployeeFormValues, version?: number) =>
    viaBackend(
      async () => {
        const body: Record<string, unknown> = { ...values };
        Object.keys(body).forEach((k) => body[k] === '' && delete body[k]);
        body.version = version;
        return (await http.patch<EmployeeDetail>(`/employees/${id}`, body)).data;
      },
      async () => {
        const { data: current } = await http.get<BeEmployeeDetail>(`/employees/${id}`);
        const patch = toPatchBody(values, current);
        if (Object.keys(patch).length) await http.patch(`/employees/${id}`, { ...patch, version: version ?? current.version });
        return fetchDetail(`/employees/${id}`);
      },
    ),
  activate: (id: string) =>
    viaBackend<EmployeeDetail & { one_time_login?: OneTimeLogin }>(
      async () => (await http.post<EmployeeDetail>(`/employees/${id}/activate`)).data,
      async () => {
        const { data } = await http.post<{ one_time_login?: OneTimeLogin }>(`/employees/${id}/activate`);
        return { ...(await fetchDetail(`/employees/${id}`)), one_time_login: data.one_time_login };
      },
    ),
  /** Demo-only shortcut (mock). The backend verifies documents/credentials through Compliance — the UI hides these buttons there. */
  onboardingChecks: async (id: string, body: { documents?: boolean; background?: boolean; credentials?: boolean }) =>
    (await http.post<{ ready: boolean; missing: string[] }>(`/employees/${id}/onboarding-checks`, body)).data,
  lifecycle: (id: string, body: { action: LifecycleAction; effective_date: string; reason: string; [k: string]: unknown }) =>
    viaBackend<LifecycleResult>(
      async () => (await http.post<LifecycleResult>(`/employees/${id}/lifecycle`, body)).data,
      async () => {
        const { reporting_manager_id, new_probation_end, ...rest } = body;
        const { data } = await http.post<Record<string, unknown>>(`/employees/${id}/lifecycle`, {
          ...rest,
          manager_id: reporting_manager_id || undefined,
          probation_end: new_probation_end || undefined,
        });
        if (data.pending_approval) return { status: 'pending_approval' };
        if (data.scheduled) return { status: 'scheduled' };
        return { status: 'applied', employee: toDetail(data as unknown as BeEmployeeDetail, await orgDictionaries()) };
      },
    ),
  requestChange: (id: string, changes: Record<string, string>, reason?: string) =>
    viaBackend(
      async () => (await http.post<ChangeRequest>(`/employees/${id}/change-requests`, { changes, reason })).data,
      async () => {
        const { data: current } = await http.get<BeEmployee>(`/employees/${id}`);
        const { data } = await http.post<BeChangeRequest>(`/employees/${id}/change-requests`, { changes: toBeChanges(changes, current), reason });
        return toChangeRequest(data);
      },
    ),
  decideChange: (id: string, decision: 'approved' | 'rejected', reason?: string) =>
    viaBackend(
      async () => (await http.post<ChangeRequest>(`/change-requests/${id}/approve`, { decision, reason })).data,
      async () => toChangeRequest((await http.post<BeChangeRequest>(`/change-requests/${id}/approve`, { decision, reason })).data),
    ),
  importTemplate: () =>
    viaBackend(
      async () => ({ columns: MOCK_IMPORT_COLUMNS, sample: MOCK_IMPORT_SAMPLE, accept: '.csv', label: 'Choose a CSV file' }),
      async () => {
        const [{ data }, d] = await Promise.all([http.get<{ columns: string[] }>('/employees/import/template'), orgDictionaries()]);
        const fac = [...d.fac.values()][0];
        const dept = [...d.dept.values()].find((x) => x.facility_id === fac?.id && x.active !== false);
        const des = [...d.desig.values()].find((x) => !x.is_clinical && x.active !== false) ?? [...d.desig.values()][0];
        const grade = [...d.grade.values()][0];
        const example: Record<string, string> = {
          first_name: 'Asha', last_name: 'Menon', dob: '1994-05-12', gender: 'female', personal_phone: '+91 9845011111',
          official_email: '', personal_email: 'asha.m@mail.example', emergency_name: 'Ravi Menon', emergency_phone: '+91 9845000000',
          facility_code: fac?.code ?? '', department_code: dept?.code ?? '', designation_code: des?.code ?? '', grade_code: grade?.code ?? '',
          employment_type: 'permanent', doj: new Date(Date.now() + 30 * 86400_000).toISOString().slice(0, 10), manager_employee_code: '', national_id: '',
        };
        return {
          columns: data.columns,
          sample: [data.columns.join(','), data.columns.map((c) => example[c] ?? '').join(',')].join('\n'),
          accept: '.csv,.xlsx',
          label: 'Choose a CSV or Excel (.xlsx) file',
        };
      },
    ),
  import: (file: File, mode: 'dry_run' | 'commit') =>
    viaBackend(
      async () => {
        const rows = parseCsv(await file.text());
        if (!rows.length) throw new Error('The file has no data rows. Use the template.');
        return (await http.post<ImportResult>('/employees/import', { rows, mode }, { headers: { 'Idempotency-Key': idempotencyKey() } })).data;
      },
      async () => {
        const form = new FormData();
        form.append('file', file, file.name);
        const { data } = await http.post<BeImportReport>('/employees/import', form, {
          params: { dry_run: mode === 'dry_run' },
          headers: { 'Idempotency-Key': idempotencyKey(), 'Content-Type': 'multipart/form-data' },
        });
        if (!data.total) throw new Error('The file has no data rows. Use the template.');
        return toImportResult(data, mode);
      },
    ),
  exportAll: (p: ListParams) =>
    viaBackend(
      async () => (await http.get<Paginated<EmployeeListItem>>('/employees', { params: { ...p, page: 1, page_size: 200 } })).data.items,
      async () => (await beEmployeePage({ ...p, page: 1, page_size: 200 })).items,
    ),
};
