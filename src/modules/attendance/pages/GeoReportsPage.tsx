import { useEffect, useState } from 'react';
import { Download, MapPin } from 'lucide-react';
import { toast } from 'sonner';
import { toOptions, useDepartments } from '@/api/lookups';
import { Alert, Button, Card, DataTable, EmptyState, Field, Input, PageHeader, Select, type Column } from '@/components/ui';
import { apiErrorMessage } from '@/lib/http';
import { geoViewsApi, policySummary, useGeoReport, usePolicyOptions, type ReportRow } from '../geoViewsApi';
import { orgToday, shiftDate } from '../time';
import { DayStatusBadge } from './PolicyAttendancePage';

const MAX_DAYS = 62;

/** Per employee per day: punches, first in / last out, worked and out-of-location time, status. Excel export. */
export default function GeoReportsPage() {
  const today = orgToday();
  const policies = usePolicyOptions();
  const departments = useDepartments();
  const [draft, setDraft] = useState({ policy_id: '', from: shiftDate(today, -6), to: today, department_id: '' });
  const [filters, setFilters] = useState<typeof draft | null>(null);
  const [exporting, setExporting] = useState(false);
  useEffect(() => {
    if (!draft.policy_id && policies.data?.length) setDraft((d) => ({ ...d, policy_id: policies.data![0].id }));
  }, [policies.data]); // eslint-disable-line react-hooks/exhaustive-deps
  const q = useGeoReport(filters ? { ...filters, department_id: filters.department_id || undefined } : null);
  const days = draft.from && draft.to ? Math.round((Date.parse(draft.to) - Date.parse(draft.from)) / 86_400_000) + 1 : 0;
  const invalid = !draft.policy_id || !draft.from || !draft.to || days < 1 || days > MAX_DAYS;
  const columns: Column<ReportRow>[] = [
    {
      key: 'emp',
      header: 'Employee',
      cell: (r) => (
        <div>
          <div className="font-medium text-ink">{r.employee}</div>
          <div className="text-xs text-ink-muted">{r.code}</div>
        </div>
      ),
    },
    { key: 'date', header: 'Date', cell: (r) => r.date },
    { key: 'day', header: 'Day', cell: (r) => r.day },
    { key: 'rec', header: 'Records (In/Out)', cell: (r) => r.records },
    { key: 'in', header: 'First In', cell: (r) => r.first_in || '—' },
    { key: 'out', header: 'Last Out', cell: (r) => r.last_out || '—' },
    { key: 'hrs', header: 'Worked Hours', cell: (r) => <span className="tabular-nums">{r.worked}</span> },
    { key: 'ool', header: 'Out-of-location', cell: (r) => <span className={r.out_of_location_minutes ? 'font-medium text-red-700 tabular-nums' : 'tabular-nums'}>{r.out_of_location}</span> },
    { key: 'st', header: 'Status', cell: (r) => <DayStatusBadge status={r.status} /> },
  ];
  const exportExcel = async () => {
    setExporting(true);
    try {
      await geoViewsApi.reportExcel({ ...draft, department_id: draft.department_id || undefined });
    } catch (e) {
      toast.error(apiErrorMessage(e));
    } finally {
      setExporting(false);
    }
  };
  return (
    <div>
      <PageHeader title="Geo Reports" subtitle="Daily punches, hours and out-of-location time for employees on a geo policy." />
      <Card className="mb-4">
        <form
          className="grid items-end gap-4 sm:grid-cols-2 lg:grid-cols-6"
          onSubmit={(e) => {
            e.preventDefault();
            setFilters(draft);
          }}
        >
          <Field label="Geo Policy" required htmlFor="gr-policy">
            <Select id="gr-policy" value={draft.policy_id} onChange={(e) => setDraft({ ...draft, policy_id: e.target.value })} options={(policies.data ?? []).map((p) => ({ value: p.id, label: p.name }))} placeholder={policies.isLoading ? 'Loading…' : 'Select policy'} />
          </Field>
          <Field label="From" htmlFor="gr-from">
            <Input id="gr-from" type="date" max={draft.to} value={draft.from} onChange={(e) => setDraft({ ...draft, from: e.target.value })} />
          </Field>
          <Field label="To" htmlFor="gr-to">
            <Input id="gr-to" type="date" min={draft.from} max={today} value={draft.to} onChange={(e) => setDraft({ ...draft, to: e.target.value })} />
          </Field>
          <Field label="Department" htmlFor="gr-dept">
            <Select id="gr-dept" placeholder="All departments" value={draft.department_id} onChange={(e) => setDraft({ ...draft, department_id: e.target.value })} options={toOptions(departments.data)} />
          </Field>
          <Button type="submit" disabled={invalid} loading={q.isFetching} className="justify-center">
            Run Report
          </Button>
          <Button variant="outline" disabled={invalid} loading={exporting} icon={<Download className="h-4 w-4" />} onClick={exportExcel} className="justify-center">
            Export Excel
          </Button>
        </form>
        {days > MAX_DAYS && <p className="mt-3 text-sm text-red-700">Choose a range of at most {MAX_DAYS} days.</p>}
        {q.data && (
          <p className="mt-4 flex flex-wrap items-center gap-2 border-t border-slate-100 pt-3 text-sm">
            <MapPin className="h-4 w-4 text-brand-600" aria-hidden />
            {policySummary(q.data.policy)} · {q.data.from} to {q.data.to}
          </p>
        )}
      </Card>
      {!filters && <Alert className="mb-4">Choose a policy and dates, then run the report.</Alert>}
      {filters && (
        <DataTable
          columns={columns}
          rows={q.data?.items}
          rowKey={(r) => `${r.employee_id}-${r.date}`}
          loading={q.isLoading}
          error={q.error ? apiErrorMessage(q.error) : null}
          onRetry={() => q.refetch()}
          dense
          empty={<EmptyState title="No attendance for these filters" />}
        />
      )}
    </div>
  );
}
