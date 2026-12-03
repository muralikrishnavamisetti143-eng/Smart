import { useState } from 'react';
import { Download, FileBarChart, Play } from 'lucide-react';
import { Button, Card, DataTable, EmptyState, Field, FormGrid, Input, PageHeader, Select, type Column } from '@/components/ui';
import { toOptions, useDepartments, useFacilities } from '@/api/lookups';
import { apiErrorMessage } from '@/lib/http';
import { cn, downloadText, formatDateTime, titleCase, toCsv } from '@/lib/utils';
import { useReport } from '../api';
import { DAILY_CELL } from '../constants';
import { DailyStatusBadge } from '../components/shared';
import { monthStart, orgToday, shiftDate } from '../time';
import type { DailyStatus, ReportKey } from '../types';

const REPORTS: { key: ReportKey; title: string; description: string; single?: boolean }[] = [
  { key: 'daily_register', title: 'Daily register', description: 'Per-employee status, in/out and hours for a day', single: true },
  { key: 'muster_roll', title: 'Muster roll', description: 'Month grid of P / A / L / HD / WO per employee' },
  { key: 'late_early', title: 'Late / early', description: 'Late-ins and early-outs beyond grace' },
  { key: 'absenteeism', title: 'Absenteeism', description: 'Absent days (LOP) and absence rate' },
  { key: 'overtime', title: 'Overtime', description: 'Approved and pending OT, night hours' },
  { key: 'work_mode_summary', title: 'Work-mode summary', description: 'Punch outcomes by work mode' },
  { key: 'geofence_exceptions', title: 'Geo-fence exceptions', description: 'Out-of-fence, flagged and mock attempts' },
  { key: 'regularizations', title: 'Regularisations', description: 'Raised, approved and rejected requests' },
];

const DAILY_STATUSES = new Set(Object.keys(DAILY_CELL));
const CODE_CLS: Record<string, string> = { P: DAILY_CELL.present.cls, A: DAILY_CELL.absent.cls, L: DAILY_CELL.on_leave.cls, WO: DAILY_CELL.weekly_off.cls, HD: DAILY_CELL.half_day.cls };

export default function ReportsPage() {
  const [key, setKey] = useState<ReportKey>('daily_register');
  const today = orgToday();
  const [form, setForm] = useState({ from: shiftDate(today, -1), to: shiftDate(today, -1), facility_id: '', department_id: '' });
  const [params, setParams] = useState<Record<string, string> | null>(null);
  const facilities = useFacilities();
  const departments = useDepartments(form.facility_id || undefined);
  const meta = REPORTS.find((r) => r.key === key)!;
  const report = useReport(key, params ?? {}, !!params);

  const choose = (k: ReportKey) => {
    setKey(k);
    setParams(null);
    const r = REPORTS.find((x) => x.key === k)!;
    setForm((f) => (r.single ? { ...f, from: shiftDate(today, -1), to: shiftDate(today, -1) } : k === 'muster_roll' ? { ...f, from: monthStart(shiftDate(today, -1)), to: shiftDate(today, -1) } : { ...f, from: shiftDate(today, -29), to: today }));
  };

  const run = () => setParams({ from: form.from, to: meta.single ? form.from : form.to, facility_id: form.facility_id, department_id: form.department_id });

  const data = report.data;
  const columns: Column<Record<string, string | number | null>>[] = (data?.columns ?? []).map((c) => ({
    key: c.key,
    header: c.label,
    align: c.align,
    className: key === 'muster_roll' && /^\d{4}-/.test(c.key) ? 'px-1' : undefined,
    cell: (r) => {
      const v = r[c.key];
      if (key === 'muster_roll' && /^\d{4}-/.test(c.key)) return <span className={cn('inline-flex h-6 w-7 items-center justify-center rounded text-[11px] font-semibold', CODE_CLS[String(v)] ?? 'text-ink-muted')}>{v}</span>;
      if (c.key === 'status' && typeof v === 'string' && DAILY_STATUSES.has(v)) return <DailyStatusBadge status={v as DailyStatus} />;
      if ((c.key === 'result' || c.key === 'review' || c.key === 'source') && typeof v === 'string') return v ? titleCase(v) : '—';
      return v === null || v === '' ? '—' : String(v);
    },
  }));

  const exportCsv = () => {
    if (!data) return;
    downloadText(`${data.key}_${data.from}_${data.to}.csv`, toCsv(data.rows, data.columns.map((c) => ({ key: c.key, label: c.label }))));
  };

  return (
    <div>
      <PageHeader title="Attendance reports" subtitle="Data-scoped to your role. Runs and exports are audited. Precise coordinates are never included." />
      <div className="grid gap-4 lg:grid-cols-[260px_1fr]">
        <Card padded={false}>
          <ul className="divide-y divide-slate-100" role="listbox" aria-label="Reports">
            {REPORTS.map((r) => (
              <li key={r.key}>
                <button role="option" aria-selected={key === r.key} onClick={() => choose(r.key)} className={cn('w-full px-4 py-3 text-left hover:bg-slate-50', key === r.key && 'bg-brand-50/70')}>
                  <p className={cn('text-sm font-medium', key === r.key ? 'text-brand-700' : 'text-ink')}>{r.title}</p>
                  <p className="text-xs text-ink-muted">{r.description}</p>
                </button>
              </li>
            ))}
          </ul>
        </Card>
        <div className="min-w-0 space-y-4">
          <Card>
            <FormGrid cols={4}>
              <Field label={meta.single ? 'Date' : 'From'} required htmlFor="rp-from">
                <Input id="rp-from" type="date" max={today} value={form.from} onChange={(e) => setForm({ ...form, from: e.target.value })} />
              </Field>
              {!meta.single && (
                <Field label="To" required htmlFor="rp-to">
                  <Input id="rp-to" type="date" min={form.from} max={today} value={form.to} onChange={(e) => setForm({ ...form, to: e.target.value })} />
                </Field>
              )}
              <Field label="Facility" htmlFor="rp-fac">
                <Select id="rp-fac" value={form.facility_id} onChange={(e) => setForm({ ...form, facility_id: e.target.value, department_id: '' })} options={toOptions(facilities.data)} placeholder="All facilities" />
              </Field>
              <Field label="Department" htmlFor="rp-dep">
                <Select id="rp-dep" value={form.department_id} onChange={(e) => setForm({ ...form, department_id: e.target.value })} options={toOptions(departments.data)} placeholder="All departments" />
              </Field>
            </FormGrid>
            <div className="mt-4 flex flex-wrap justify-end gap-2">
              <Button variant="outline" icon={<Download className="h-4 w-4" />} onClick={exportCsv} disabled={!data?.rows.length}>
                Export CSV
              </Button>
              <Button icon={<Play className="h-4 w-4" />} onClick={run} loading={report.isFetching} disabled={!form.from || (!meta.single && (!form.to || form.to < form.from))}>
                Run report
              </Button>
            </div>
          </Card>
          {!params ? (
            <Card>
              <EmptyState icon={FileBarChart} title={meta.title} description={`${meta.description}. Choose filters and run the report.`} />
            </Card>
          ) : (
            <>
              {data && (
                <p className="text-xs text-ink-muted">
                  {data.title} · {data.from === data.to ? data.from : `${data.from} → ${data.to}`} · {data.rows.length} rows · generated {formatDateTime(data.generated_at)}
                </p>
              )}
              <DataTable
                columns={columns.length ? columns : [{ key: 'x', header: '', cell: () => null }]}
                rows={data?.rows.map((r, i) => ({ ...r, __row: i }))}
                rowKey={(r) => String(r.__row)}
                loading={report.isLoading}
                error={report.isError ? apiErrorMessage(report.error) : null}
                onRetry={() => report.refetch()}
                dense
                empty={<EmptyState title="No rows" description="Nothing matches these filters for the selected period." />}
              />
            </>
          )}
        </div>
      </div>
    </div>
  );
}
