import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { toast } from 'sonner';
import { BadgeCheck, CalendarClock, Download, FileSpreadsheet, FileText, Info, Lock, Play } from 'lucide-react';
import { Alert, Badge, Button, Card, CardHeader, ConfirmDialog, DataTable, EmptyState, ErrorState, Field, Input, Masked, PageHeader, ProgressBar, Select, Skeleton, StatusBadge, type Column } from '@/components/ui';
import { usePermissions } from '@/auth/store';
import { toOptions, useDepartments, useFacilities } from '@/api/lookups';
import { apiErrorCode, apiErrorMessage } from '@/lib/http';
import { downloadText, formatDateTime, toCsv } from '@/lib/utils';
import { getJob, runForExport, runReport, useExportReport, useReport, useSignOff } from '../api';
import type { ReportColumn, ReportDef, RunResult } from '../types';
import { fmtValue } from '../components/format';

const EMPLOYMENT = ['permanent', 'contract', 'visiting_consultant', 'locum', 'intern', 'outsourced'].map((v) => ({ value: v, label: v.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()) }));
const iso = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
const lastMonth = () => {
  const d = new Date();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() - 1);
  return d.toISOString().slice(0, 7);
};

function defaults(def: ReportDef): Record<string, string> {
  const p: Record<string, string> = {};
  def.params.forEach((x) => {
    if (x.type === 'date_range') {
      p.from = def.category === 'roster' ? iso(0) : iso(-7);
      p.to = def.category === 'roster' ? iso(6) : iso(-1);
    }
    if (x.type === 'month') p.month = lastMonth();
  });
  return p;
}

function Cell({ col, v }: { col: ReportColumn; v: string | number | null | undefined }) {
  if (col.type === 'masked') return <Masked value={v === null || v === undefined ? null : String(v)} />;
  if (col.type === 'status') return <StatusBadge status={v === null || v === undefined ? null : String(v)} />;
  return <>{fmtValue(v, col.type)}</>;
}

type RunState =
  | { kind: 'idle' }
  | { kind: 'running' }
  | { kind: 'job'; jobId: string; progress: number; status: string; message: string }
  | { kind: 'done'; result: RunResult; jobId?: string }
  | { kind: 'error'; message: string; code?: string };

export function ReportViewerPage() {
  const { key = '' } = useParams();
  const nav = useNavigate();
  const { can } = usePermissions();
  const def = useReport(key);
  const facilities = useFacilities();
  const [params, setParams] = useState<Record<string, string>>({});
  const departments = useDepartments(params.facility || undefined);
  const [state, setState] = useState<RunState>({ kind: 'idle' });
  const [page, setPage] = useState(1);
  const [sort, setSort] = useState<string | undefined>();
  const [exporting, setExporting] = useState(false);
  const [signOff, setSignOff] = useState(false);
  const [certified, setCertified] = useState<string | null>(null);
  const exp = useExportReport();
  const sign = useSignOff();
  const poll = useRef<number | null>(null);
  const PAGE = 25;

  useEffect(() => {
    if (def.data) {
      setParams(defaults(def.data));
      setState({ kind: 'idle' });
      setPage(1);
      setSort(undefined);
      setCertified(null);
    }
  }, [def.data?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => () => {
    if (poll.current) window.clearTimeout(poll.current);
  }, []);

  const pollJob = (jobId: string, p: number, s?: string) => {
    if (poll.current) window.clearTimeout(poll.current);
    const tick = async () => {
      try {
        const j = await getJob(jobId, p, PAGE, s);
        if (j.status === 'success' && j.result) setState({ kind: 'done', result: j.result, jobId });
        else if (j.status === 'failed') setState({ kind: 'error', message: j.error ?? 'The background job failed. Narrow the scope and try again.' });
        else {
          setState((prev) => ({ kind: 'job', jobId, progress: j.progress, status: j.status, message: prev.kind === 'job' ? prev.message : 'Running as a background job' }));
          poll.current = window.setTimeout(tick, 1000);
        }
      } catch (e) {
        setState({ kind: 'error', message: apiErrorMessage(e), code: apiErrorCode(e) });
      }
    };
    tick();
  };

  const run = async (p = 1, s = sort) => {
    if (params.from && params.to && params.from > params.to) return toast.error('Start date must be on or before the end date.');
    setPage(p);
    if (state.kind === 'done' && state.jobId) {
      // Already a job result → page through it without re-running.
      return pollJob(state.jobId, p, s);
    }
    setState({ kind: 'running' });
    try {
      const res = await runReport(key, { params, page: p, page_size: PAGE, sort: s });
      if (res.status === 'queued') {
        setState({ kind: 'job', jobId: res.job_id, progress: 0, status: 'queued', message: res.message });
        pollJob(res.job_id, p, s);
      } else setState({ kind: 'done', result: res });
    } catch (e) {
      setState({ kind: 'error', message: apiErrorMessage(e), code: apiErrorCode(e) });
    }
  };

  const setParam = (k: string, v: string) => {
    setParams((prev) => ({ ...prev, [k]: v, ...(k === 'facility' ? { department: '' } : {}) }));
    if (state.kind === 'done') setState({ kind: 'idle' });
  };

  const exportCsv = async () => {
    if (!def.data) return;
    setExporting(true);
    try {
      const r = await runForExport(key, params, sort);
      const header = r.watermark ? `# Confidential — ${r.watermark}\n` : '';
      downloadText(`${key}-${new Date().toISOString().slice(0, 10)}.csv`, header + toCsv(r.rows, r.columns.map((c) => ({ key: c.key, label: c.label }))));
      toast.success(`Exported ${r.total} row(s) to CSV`);
    } catch (e) {
      toast.error(apiErrorMessage(e));
    } finally {
      setExporting(false);
    }
  };

  if (def.isLoading) return <Skeleton className="h-96" />;
  if (def.error)
    return (
      <Card>
        <ErrorState message={apiErrorCode(def.error)?.toLowerCase() === 'not_found' ?'This report is not available — it may be outside your access.' : apiErrorMessage(def.error)} onRetry={() => def.refetch()} />
      </Card>
    );
  const d = def.data!;
  const result = state.kind === 'done' ? state.result : null;
  const exportTitle = d.can_export ? undefined : d.export_denied_reason ?? 'No export right';
  const columns: Column<Record<string, string | number | null>>[] = (result?.columns ?? d.columns).map((c) => ({
    key: c.key,
    header: (
      <span className="inline-flex items-center gap-1">
        {c.label}
        {c.type === 'masked' && <Lock className="h-3 w-3" aria-label="masked" />}
      </span>
    ),
    sortable: c.type !== 'masked',
    align: c.type === 'money' || c.type === 'number' || c.type === 'percent' ? 'right' : 'left',
    className: c.type === 'money' || c.type === 'number' || c.type === 'percent' ? 'tabular-nums' : undefined,
    cell: (row) => <Cell col={c} v={row[c.key]} />,
  }));

  return (
    <div>
      <PageHeader
        title={d.name}
        subtitle={d.description}
        breadcrumbs={
          <>
            <Link to="/reports" className="hover:underline">
              Reports
            </Link>{' '}
            / {d.kind === 'adhoc' ? 'Ad-hoc' : d.category}
          </>
        }
        actions={
          <>
            <span title={exportTitle}>
              <Button variant="outline" icon={<Download className="h-4 w-4" />} onClick={exportCsv} loading={exporting} disabled={!d.can_export}>
                CSV
              </Button>
            </span>
            <span title={exportTitle}>
              <Button variant="outline" icon={<FileSpreadsheet className="h-4 w-4" />} disabled={!d.can_export || exp.isPending} onClick={() => exp.mutate({ id: key, format: 'xlsx', params })}>
                Excel
              </Button>
            </span>
            <span title={exportTitle}>
              <Button variant="outline" icon={<FileText className="h-4 w-4" />} disabled={!d.can_export || exp.isPending} onClick={() => exp.mutate({ id: key, format: 'pdf', params })}>
                PDF
              </Button>
            </span>
            <span title={d.can_schedule ? 'Schedule delivery' : d.schedule_denied_reason ?? undefined}>
              <Button variant="outline" icon={<CalendarClock className="h-4 w-4" />} disabled={!d.can_schedule} onClick={() => nav(`/reports/schedules?report=${key}`)}>
                Schedule
              </Button>
            </span>
          </>
        }
      />

      {d.locked && (
        <Alert tone="blue" className="mb-4" title={`Locked compliance template · ${d.version}`}>
          Columns and layout are fixed; you can change the period and scope only. Closed periods re-run identically from the certified snapshot.
          {d.sign_off_required && ' This output requires sign-off before release.'}
        </Alert>
      )}
      {!d.can_export && (
        <p className="mb-3 flex items-center gap-1.5 text-xs text-ink-muted">
          <Info className="h-3.5 w-3.5" aria-hidden /> {d.export_denied_reason}
        </p>
      )}

      <Card className="mb-4">
        <CardHeader title="Parameters" subtitle="Results are pre-filtered to your data scope." />
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {d.params.map((p) => {
            if (p.type === 'date_range')
              return (
                <div key={p.key} className="grid grid-cols-2 gap-2 sm:col-span-2">
                  <Field label="From">
                    <Input type="date" value={params.from ?? ''} onChange={(e) => setParam('from', e.target.value)} />
                  </Field>
                  <Field label="To">
                    <Input type="date" value={params.to ?? ''} onChange={(e) => setParam('to', e.target.value)} />
                  </Field>
                </div>
              );
            if (p.type === 'month')
              return (
                <Field key={p.key} label={p.label}>
                  <Input type="month" value={params.month ?? ''} onChange={(e) => setParam('month', e.target.value)} />
                </Field>
              );
            const opts = p.type === 'facility' ? toOptions(facilities.data) : p.type === 'department' ? toOptions(departments.data) : p.type === 'employment_type' ? EMPLOYMENT : p.options ?? [];
            const placeholder = p.type === 'facility' ? 'All facilities in scope' : p.type === 'department' ? 'All departments in scope' : 'Any';
            return (
              <Field key={p.key} label={p.label}>
                <Select value={params[p.key] ?? ''} onChange={(e) => setParam(p.key, e.target.value)} options={opts} placeholder={placeholder} />
              </Field>
            );
          })}
        </div>
        <div className="mt-4 flex flex-wrap items-center gap-2">
          <Button icon={<Play className="h-4 w-4" />} onClick={() => run(1)} loading={state.kind === 'running'} disabled={state.kind === 'job'}>
            Run report
          </Button>
          {d.sign_off_required && (can('payroll.approve') || can('compliance.manage')) && (
            <Button variant="outline" icon={<BadgeCheck className="h-4 w-4" />} disabled={!result} onClick={() => setSignOff(true)} title={result ? 'Certify this snapshot' : 'Run the report first'}>
              Sign off
            </Button>
          )}
          {certified && <Badge tone="green" icon={<BadgeCheck className="h-3 w-3" aria-hidden />}>{certified}</Badge>}
        </div>
      </Card>

      {state.kind === 'job' && (
        <Card className="mb-4">
          <p className="text-sm font-medium text-ink">{state.message}</p>
          <p className="mb-2 text-xs text-ink-muted">
            {state.status === 'queued' ? 'Queued…' : `Running… ${state.progress}%`} — you can keep working; large results can also be narrowed by scope or scheduled.
          </p>
          <ProgressBar value={state.progress} label="Report job progress" />
        </Card>
      )}

      {state.kind === 'error' && (
        <Card className="mb-4">
          <ErrorState message={state.code?.toLowerCase() === 'forbidden' ? 'This report is outside your current access.' : state.message} onRetry={() => run(page)} />
        </Card>
      )}

      {state.kind === 'idle' && (
        <Card>
          <EmptyState icon={Play} title="Set parameters and run the report" description="Defaults use your scope and the most recent period." />
        </Card>
      )}

      {(state.kind === 'running' || result) && (
        <>
          {result && (
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-xs text-ink-muted">
              <span>
                <span className="font-medium text-ink-soft">Scope:</span> {result.scope_label} · <span className="font-medium text-ink-soft">Data as of:</span> {formatDateTime(result.as_of)}
                {result.masked_columns.length > 0 && ` · ${result.masked_columns.length} masked column(s)`}
              </span>
              {result.watermark && <span>Watermark: {result.watermark}</span>}
            </div>
          )}
          <DataTable
            dense
            columns={columns}
            rows={result?.rows.map((r, i) => ({ ...r, __k: `${page}-${i}` }))}
            rowKey={(r) => String(r.__k)}
            loading={state.kind === 'running'}
            page={page}
            pageSize={PAGE}
            total={result?.total}
            onPageChange={(p) => run(p)}
            sort={sort}
            onSortChange={(s) => {
              setSort(s);
              run(1, s);
            }}
            empty={<EmptyState title="No data for these parameters" description="Widen the date range or clear filters. Results outside your access are never shown." />}
          />
          {result?.totals && result.rows.length > 0 && (
            <Card className="mt-3" padded>
              <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-ink-muted">Totals (all {result.total} rows)</p>
              <dl className="flex flex-wrap gap-x-8 gap-y-2 text-sm">
                {Object.entries(result.totals).map(([k, v]) => {
                  const c = result.columns.find((x) => x.key === k);
                  return (
                    <div key={k}>
                      <dt className="text-xs text-ink-muted">{c?.label ?? k}</dt>
                      <dd className="font-semibold tabular-nums text-ink">{fmtValue(v, c?.type ?? 'number')}</dd>
                    </div>
                  );
                })}
              </dl>
            </Card>
          )}
        </>
      )}
      <ConfirmDialog
        open={signOff}
        onClose={() => setSignOff(false)}
        title="Certify this snapshot?"
        message="Your name and time are recorded against this period's snapshot. Certified outputs can then be released."
        confirmLabel="Sign off"
        tone="success"
        loading={sign.isPending}
        onConfirm={() =>
          sign.mutate(
            { id: key, period: params.month },
            {
              onSuccess: (r) => {
                setSignOff(false);
                if (r.certified_at) {
                  setCertified(`Certified by ${r.certified_by ?? '—'} · ${formatDateTime(r.certified_at)}`);
                  toast.success('Snapshot certified');
                } else {
                  // Real backend: the first sign-off freezes the snapshot; a different signatory certifies it.
                  setCertified('Snapshot frozen · awaiting certification');
                  toast.success(r.message ?? 'Snapshot frozen');
                }
              },
            },
          )
        }
      />
    </div>
  );
}
