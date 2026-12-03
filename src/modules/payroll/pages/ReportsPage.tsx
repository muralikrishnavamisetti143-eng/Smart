import { useSearchParams } from 'react-router-dom';
import { BarChart3, FileSpreadsheet } from 'lucide-react';
import { Alert, Card, CardHeader, EmptyState, Field, PageHeader, Select } from '@/components/ui';
import { usePermissions } from '@/auth/store';
import { apiErrorMessage } from '@/lib/http';
import { cn } from '@/lib/utils';
import { useReport, useReportCatalog, useRuns } from '../api';
import { CsvButton, LoadingBlock, QueryState, ReportTable } from '../components/common';

export default function ReportsPage() {
  const [sp, setSp] = useSearchParams();
  const { can } = usePermissions();
  const cat = useReportCatalog();
  const runs = useRuns({ page_size: 50 });
  const key = sp.get('key') ?? cat.data?.[0]?.key ?? null;
  const runId = sp.get('run') ?? '';
  const compare = sp.get('compare') ?? '';
  const meta = cat.data?.find((r) => r.key === key);
  const report = useReport(key, { run_id: runId || undefined, compare_run_id: key === 'variance' ? compare || undefined : undefined });
  const runOpts = (runs.data?.items ?? []).filter((r) => r.totals).map((r) => ({ value: r.id, label: `${r.run_no} · ${r.period_label} · ${r.status}` }));
  const set = (patch: Record<string, string>) => {
    const next = new URLSearchParams(sp);
    Object.entries(patch).forEach(([k, v]) => (v ? next.set(k, v) : next.delete(k)));
    setSp(next, { replace: true });
  };

  return (
    <div>
      <PageHeader title="Payroll reports" subtitle="Generated from locked runs (or the run you pick), data-scoped and audited. Export to CSV." />
      {!can(['payroll.run', 'payroll.approve', 'payroll.lock', 'payroll.disburse']) && (
        <Alert tone="blue" className="mb-4">
          Your role sees cost summaries only (variance and cost by department).
        </Alert>
      )}
      <div className="grid gap-6 lg:grid-cols-[260px_1fr]">
        <Card padded={false}>
          <QueryState isLoading={cat.isLoading} error={cat.error} onRetry={cat.refetch}>
            <nav className="divide-y divide-slate-100" aria-label="Reports">
              {cat.data?.map((r) => (
                <button key={r.key} onClick={() => set({ key: r.key })} className={cn('block w-full px-4 py-3 text-left hover:bg-slate-50', r.key === key && 'bg-brand-50')} aria-current={r.key === key}>
                  <p className={cn('text-sm font-medium', r.key === key ? 'text-brand-700' : 'text-ink')}>{r.title}</p>
                  <p className="text-xs text-ink-muted">{r.description}</p>
                </button>
              ))}
            </nav>
          </QueryState>
        </Card>
        <div className="min-w-0 space-y-4">
          {meta ? (
            <>
              <Card>
                <CardHeader title={meta.title} subtitle={report.data?.subtitle ?? meta.description} actions={<CsvButton report={report.data} />} />
                {meta.needs_run && (
                  <div className="flex flex-wrap gap-4">
                    <Field label="Run">
                      <Select placeholder="Latest locked run" value={runId} onChange={(e) => set({ run: e.target.value })} options={runOpts} className="w-80" />
                    </Field>
                    {key === 'variance' && (
                      <Field label="Compare with">
                        <Select placeholder="Previous regular run" value={compare} onChange={(e) => set({ compare: e.target.value })} options={runOpts} className="w-80" />
                      </Field>
                    )}
                  </div>
                )}
              </Card>
              {report.isLoading ? (
                <LoadingBlock rows={5} />
              ) : report.error ? (
                <Alert tone="red" title="Couldn't load report">
                  {apiErrorMessage(report.error)}
                </Alert>
              ) : report.data ? (
                <ReportTable report={report.data} maxHeight="65vh" />
              ) : null}
            </>
          ) : (
            <Card>
              <EmptyState icon={cat.data?.length === 0 ? FileSpreadsheet : BarChart3} title="Choose a report" />
            </Card>
          )}
        </div>
      </div>
    </div>
  );
}
