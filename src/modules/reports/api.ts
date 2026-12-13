import { useQuery } from '@tanstack/react-query';
import { apiErrorCode, http } from '@/lib/http';
import { useApiMutation } from '@/lib/query';
import { viaBackend } from '@/lib/backend';
import type {
  AdhocPreview,
  AdhocQuery,
  DashboardDef,
  DashboardFilters,
  DashboardId,
  DashboardSummary,
  Dataset,
  DistributionList,
  JobAccepted,
  JobStatus,
  Output,
  ReportDef,
  RunResult,
  Schedule,
  ScheduleRun,
  WidgetEnvelope,
} from './types';
import {
  absoluteUrl,
  fromBeDataset,
  fromBeDef,
  fromBeLayout,
  fromBeList,
  fromBeOutput,
  fromBePreview,
  fromBeRole,
  fromBeRun,
  fromBeSchedule,
  rawDef,
  rememberDefs,
  reportCode,
  scopeLabel,
  toBeParams,
  toBeRole,
  toBeSchedule,
  toBeSpec,
  toRunResult,
  type BeColumn,
  type BeDataset,
  type BeDefinition,
  type BeLayout,
  type BeList,
  type BeOutput,
  type BeRun,
  type BeRunResponse,
  type BeSchedule,
} from './be';

const B = '/reporting';
export const rk = { all: ['reporting'] as const };
const enc = (id: string) => encodeURIComponent(reportCode(id));

/* ---------- Dashboards ---------- */
export const useDashboards = () =>
  useQuery({
    queryKey: ['reporting', 'dashboards'],
    staleTime: 5 * 60_000,
    queryFn: () =>
      viaBackend(
        async () => (await http.get<DashboardSummary[]>(`${B}/dashboards`)).data,
        async () => (await http.get<{ role: string; name: string }[]>(`${B}/dashboards`)).data.map((d) => ({ id: fromBeRole(d.role), name: d.name })),
      ),
  });

export const useDashboard = (id?: DashboardId) =>
  useQuery({
    queryKey: ['reporting', 'dashboard', id],
    enabled: !!id,
    staleTime: 5 * 60_000,
    queryFn: () =>
      viaBackend(
        async () => (await http.get<DashboardDef>(`${B}/dashboards/${id}`)).data,
        async () => fromBeLayout((await http.get<BeLayout>(`${B}/dashboards/${toBeRole(id!)}/layout`)).data),
      ),
  });

export const useSaveDashboardPrefs = (id: DashboardId) =>
  useApiMutation(
    (v: { hidden: string[]; default_period?: string }) =>
      viaBackend(
        async () => (await http.put<DashboardDef>(`${B}/dashboards/${id}`, v)).data,
        async () => fromBeLayout((await http.put<BeLayout>(`${B}/dashboards/${toBeRole(id)}`, v)).data),
      ),
    { success: 'Dashboard layout saved', invalidate: [['reporting', 'dashboard', id]] },
  );

/** Each widget loads independently — one failing tile never breaks the page. Cached 2 min; refresh re-fetches. */
export function useWidget<T>(dash: DashboardId, wid: string, f: DashboardFilters, enabled = true) {
  return useQuery({
    queryKey: ['reporting', 'widget', dash, wid, f],
    enabled,
    staleTime: 2 * 60_000,
    retry: (n, e) => n < 1 && apiErrorCode(e) !== 'NOT_FOUND',
    queryFn: () =>
      viaBackend(
        async () => (await http.get<WidgetEnvelope<T>>(`${B}/dashboards/${dash}/widgets/${wid}/data`, { params: { period: f.period, facility: f.facility || undefined, dept: f.department || undefined } })).data,
        async () =>
          (await http.get<WidgetEnvelope<T>>(`${B}/dashboards/${toBeRole(dash)}/widgets/${wid}/data`, { params: { period: f.period, facility_id: f.facility || undefined, department_id: f.department || undefined } })).data,
      ),
  });
}

/* ---------- Reports ---------- */
export const useReportCatalog = () =>
  useQuery({
    queryKey: ['reporting', 'catalog'],
    queryFn: () =>
      viaBackend(
        async () => (await http.get<ReportDef[]>(`${B}/reports`)).data,
        async () => {
          const rows = (await http.get<BeDefinition[]>(`${B}/reports`)).data;
          rememberDefs(rows);
          return rows.map(fromBeDef);
        },
      ),
  });

export const useReport = (id?: string) =>
  useQuery({
    queryKey: ['reporting', 'report', id],
    enabled: !!id,
    queryFn: () =>
      viaBackend(
        async () => (await http.get<ReportDef>(`${B}/reports/${id}`)).data,
        async () => {
          const d = (await http.get<BeDefinition>(`${B}/reports/${enc(id!)}`)).data;
          rememberDefs([d]);
          return fromBeDef(d);
        },
      ),
  });

export interface RunArgs {
  params: Record<string, string>;
  page: number;
  page_size: number;
  sort?: string;
}

/* Backend runs return the whole (capped) result; page/sort client-side. A short-lived cache lets paging and sorting
   reuse the last run instead of re-running (and re-auditing) the report for every page. */
let lastRun: { key: string; at: number; data: BeRunResponse } | null = null;

async function backendRun(id: string, params: Record<string, string>, fresh: boolean): Promise<BeRunResponse> {
  const def = await rawDef(id);
  const body = { params: toBeParams(params, def.params ?? []) };
  const key = `${def.code}|${JSON.stringify(body.params)}`;
  if (!fresh && lastRun && lastRun.key === key && Date.now() - lastRun.at < 60_000) return lastRun.data;
  const res = await http.post<BeRunResponse>(`${B}/reports/${encodeURIComponent(def.code)}/run`, body);
  lastRun = { key, at: Date.now(), data: res.data };
  return res.data;
}

export function runReport(id: string, args: RunArgs) {
  return viaBackend(
    async () => (await http.post<RunResult | JobAccepted>(`${B}/reports/${id}/run`, args)).data,
    async (): Promise<RunResult | JobAccepted> => {
      const r = await backendRun(id, args.params, args.page === 1 && !args.sort);
      if (!r.columns || !r.rows) return { status: 'queued', job_id: r.job_id, message: r.message ?? 'Large result — running as a background job' };
      return toRunResult({ columns: r.columns, rows: r.rows, totals: r.totals, data_as_of: r.data_as_of }, await scopeLabel(args.params), args.page, args.page_size, args.sort);
    },
  );
}

export function runForExport(id: string, params: Record<string, string>, sort?: string) {
  return viaBackend(
    async () => (await http.post<RunResult>(`${B}/reports/${id}/run`, { params, sort, for_export: true, page: 1, page_size: 5000 })).data,
    async () => {
      const r = await backendRun(id, params, true);
      let cols = r.columns;
      let rows = r.rows;
      let totals = r.totals;
      if (!cols || !rows) {
        // large result: read every page of the job
        rows = [];
        for (let page = 1; ; page++) {
          const j = (await http.get<{ columns: BeColumn[]; rows: Record<string, unknown>[]; totals?: Record<string, unknown>; row_count: number }>(`${B}/reports/jobs/${r.job_id}`, { params: { page, page_size: 1000 } })).data;
          cols = j.columns;
          totals = j.totals;
          rows.push(...j.rows);
          if (!j.rows.length || rows.length >= j.row_count) break;
        }
      }
      return toRunResult({ columns: cols ?? [], rows, totals, data_as_of: r.data_as_of }, await scopeLabel(params), 1, Math.max(rows.length, 1), sort);
    },
  );
}

export function getJob(jobId: string, page: number, pageSize: number, sort?: string) {
  return viaBackend(
    async () => (await http.get<JobStatus>(`${B}/reports/jobs/${jobId}`, { params: { page, page_size: pageSize, sort } })).data,
    async (): Promise<JobStatus> => {
      // Fetch the full stored result once so sorting spans all rows, then page client-side.
      const j = (
        await http.get<{ status: string; row_count: number; columns?: BeColumn[]; rows?: Record<string, unknown>[]; totals?: Record<string, unknown>; error?: string | null; finished_at?: string }>(`${B}/reports/jobs/${jobId}`, {
          params: { page: 1, page_size: 1000 },
        })
      ).data;
      if (j.status === 'failed') return { job_id: jobId, status: 'failed', progress: 100, error: j.error ?? null };
      if (!j.columns || !j.rows) return { job_id: jobId, status: 'running', progress: 50 };
      return { job_id: jobId, status: 'success', progress: 100, result: await toRunResult({ columns: j.columns, rows: j.rows, totals: j.totals, data_as_of: j.finished_at }, 'Your data scope', page, pageSize, sort) };
    },
  );
}

export const useExportReport = () =>
  useApiMutation(
    (v: { id: string; format: 'xlsx' | 'pdf'; params: Record<string, string> }) =>
      viaBackend(
        async () => (await http.post<{ output_id: string }>(`${B}/reports/${v.id}/export`, v)).data,
        async () => {
          const def = await rawDef(v.id);
          return (await http.post<{ output_id: string }>(`${B}/reports/${encodeURIComponent(def.code)}/export`, { format: v.format, params: toBeParams(v.params, def.params ?? []) })).data;
        },
      ),
    { success: 'Export ready — it is listed in My reports', invalidate: [['reporting', 'outputs']] },
  );

export interface SignOffResult {
  certified_by: string | null;
  certified_at: string | null;
  message?: string;
}

export const useSignOff = () =>
  useApiMutation((v: { id: string; period?: string }) =>
    viaBackend(
      async () => (await http.post<SignOffResult>(`${B}/reports/${v.id}/sign-off`, v)).data,
      async () => {
        const r = (await http.post<{ certified_by_name?: string | null; certified_at?: string | null; message?: string }>(`${B}/reports/${enc(v.id)}/sign-off`, { period: v.period || undefined })).data;
        return { certified_by: r.certified_by_name ?? null, certified_at: r.certified_at ?? null, message: r.message };
      },
    ),
  );

/* ---------- Outputs ---------- */
export const useOutputs = () =>
  useQuery({
    queryKey: ['reporting', 'outputs'],
    queryFn: () =>
      viaBackend(
        async () => (await http.get<Output[]>(`${B}/outputs`)).data,
        async () => (await http.get<BeOutput[]>(`${B}/outputs`)).data.map(fromBeOutput),
      ),
    refetchInterval: (q) => (q.state.data?.some((o) => o.status === 'queued') ? 1500 : false),
  });

/** Mock: inline text content. Backend: a fresh signed link (entitlement re-checked) — `url` is set instead. */
export function downloadOutput(id: string) {
  return viaBackend(
    async () => (await http.get<{ file_name: string; mime: string; content: string; url?: string }>(`${B}/outputs/${id}`)).data,
    async () => {
      const o = (await http.get<{ url: string; format: string }>(`${B}/outputs/${id}`)).data;
      return { file_name: `report-${id}.${o.format}`, mime: '', content: '', url: absoluteUrl(o.url) };
    },
  );
}

/* ---------- Builder ---------- */
export const useDatasets = () =>
  useQuery({
    queryKey: ['reporting', 'datasets'],
    staleTime: 10 * 60_000,
    queryFn: () =>
      viaBackend(
        async () => (await http.get<Dataset[]>(`${B}/datasets`)).data,
        async () => (await http.get<BeDataset[]>(`${B}/datasets`)).data.map(fromBeDataset),
      ),
  });

export const usePreview = () =>
  useApiMutation((q: AdhocQuery) =>
    viaBackend(
      async () => (await http.post<AdhocPreview>(`${B}/reports/adhoc/preview`, q)).data,
      async () => fromBePreview((await http.post<{ columns: BeColumn[]; rows: Record<string, unknown>[]; truncated: boolean }>(`${B}/reports/adhoc/preview`, toBeSpec(q))).data),
    ),
  );

export const useSaveAdhoc = () =>
  useApiMutation(
    (v: { id?: string; name: string; description?: string; query: AdhocQuery }) =>
      viaBackend(
        async () => (await (v.id ? http.put<ReportDef>(`${B}/reports/adhoc/${v.id}`, v) : http.post<ReportDef>(`${B}/reports/adhoc`, v))).data,
        async () => {
          const body = { name: v.name, description: v.description, spec: toBeSpec(v.query) };
          const d = (await (v.id ? http.put<BeDefinition>(`${B}/reports/adhoc/${enc(v.id)}`, body) : http.post<BeDefinition>(`${B}/reports/adhoc`, body))).data;
          rememberDefs([d]);
          return fromBeDef(d);
        },
      ),
    { success: 'Report saved to My reports', invalidate: [['reporting', 'catalog']] },
  );

export const useShareReport = () =>
  useApiMutation(
    (v: { id: string; roles: string[]; users: string[] }) =>
      viaBackend(
        async () => (await http.post<ReportDef>(`${B}/reports/${v.id}/share`, v)).data,
        async () => fromBeDef((await http.post<BeDefinition>(`${B}/reports/${enc(v.id)}/share`, { role_codes: v.roles, employee_ids: v.users })).data),
      ),
    { success: 'Sharing updated — recipients see only rows within their own scope', invalidate: [['reporting', 'catalog']] },
  );

export const useDeleteAdhoc = () =>
  useApiMutation(
    (id: string) =>
      viaBackend(
        async () => (await http.delete(`${B}/reports/adhoc/${id}`)).data,
        async () => (await http.delete(`${B}/reports/adhoc/${enc(id)}`)).data,
      ),
    { success: 'Report deleted', invalidate: [['reporting', 'catalog']] },
  );

/* ---------- Schedules ---------- */
export const useSchedules = () =>
  useQuery({
    queryKey: ['reporting', 'schedules'],
    queryFn: () =>
      viaBackend(
        async () => (await http.get<Schedule[]>(`${B}/schedules`)).data,
        async () => (await http.get<BeSchedule[]>(`${B}/schedules`)).data.map(fromBeSchedule),
      ),
  });

export const useScheduleRuns = (id?: string) =>
  useQuery({
    queryKey: ['reporting', 'runs', id],
    enabled: !!id,
    queryFn: () =>
      viaBackend(
        async () => (await http.get<ScheduleRun[]>(`${B}/schedules/${id}/runs`)).data,
        async () => (await http.get<BeRun[]>(`${B}/schedules/${id}/runs`)).data.map(fromBeRun),
      ),
  });

export type ScheduleInput = Omit<Schedule, 'id' | 'report_name' | 'next_run' | 'owner_name' | 'last_run' | 'distribution_list_name'> & { id?: string };

export const useSaveSchedule = () =>
  useApiMutation(
    (v: ScheduleInput) =>
      viaBackend(
        async () => (await (v.id ? http.put<Schedule>(`${B}/schedules/${v.id}`, v) : http.post<Schedule>(`${B}/schedules`, v))).data,
        async () => {
          const def = await rawDef(v.report_id);
          const body = toBeSchedule(v, def.params ?? []);
          return fromBeSchedule((await (v.id ? http.put<BeSchedule>(`${B}/schedules/${v.id}`, body) : http.post<BeSchedule>(`${B}/schedules`, body))).data);
        },
      ),
    { success: 'Schedule saved', invalidate: [['reporting', 'schedules']] },
  );

export const useDeleteSchedule = () =>
  useApiMutation((id: string) => http.delete(`${B}/schedules/${id}`).then((r) => r.data), { success: 'Schedule deleted', invalidate: [['reporting', 'schedules']] });

export const useRunScheduleNow = () =>
  useApiMutation(
    (id: string) =>
      viaBackend(
        async () => (await http.post<ScheduleRun>(`${B}/schedules/${id}/run-now`)).data,
        async () => fromBeRun((await http.post<BeRun>(`${B}/schedules/${id}/run`)).data),
      ),
    { success: 'Run started — outputs delivered', invalidate: [['reporting', 'schedules'], ['reporting', 'runs'], ['reporting', 'outputs']] },
  );

export const useRetryRun = () =>
  useApiMutation(
    (v: { scheduleId: string; runId: string }) =>
      viaBackend(
        async () => (await http.post<ScheduleRun>(`${B}/schedules/${v.scheduleId}/runs/${v.runId}/retry`)).data,
        async () => fromBeRun((await http.post<BeRun>(`${B}/schedules/${v.scheduleId}/runs/${v.runId}/retry`)).data),
      ),
    { success: 'Failed deliveries retried', invalidate: [['reporting', 'schedules'], ['reporting', 'runs']] },
  );

export const useDistributionLists = () =>
  useQuery({
    queryKey: ['reporting', 'lists'],
    queryFn: () =>
      viaBackend(
        async () => (await http.get<DistributionList[]>(`${B}/distribution-lists`)).data,
        async () => (await http.get<BeList[]>(`${B}/distribution-lists`)).data.map(fromBeList),
      ),
  });

export const useSaveList = () =>
  useApiMutation(
    (v: { id?: string; name: string; members: string[]; facility_scope?: string }) =>
      viaBackend(
        async () => (await (v.id ? http.put<DistributionList>(`${B}/distribution-lists/${v.id}`, v) : http.post<DistributionList>(`${B}/distribution-lists`, v))).data,
        async () => {
          // Backend facility scope takes facility ids; the free-text scope from this form is not sent.
          const body = v.id ? { name: v.name, members: [], member_emails: v.members } : { name: v.name, member_emails: v.members };
          return fromBeList((await (v.id ? http.put<BeList>(`${B}/distribution-lists/${v.id}`, body) : http.post<BeList>(`${B}/distribution-lists`, body))).data);
        },
      ),
    { success: 'Distribution list saved', invalidate: [['reporting', 'lists'], ['reporting', 'schedules']] },
  );
