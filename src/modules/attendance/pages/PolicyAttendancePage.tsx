import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { MapPin } from 'lucide-react';
import { toOptions, useDepartments } from '@/api/lookups';
import { Alert, Button, Card, DataTable, EmptyState, Field, Input, PageHeader, Select, type Column } from '@/components/ui';
import { apiErrorMessage, http } from '@/lib/http';
import { WORK_MODE_LABEL, WORK_MODE_OPTIONS } from '../constants';
import { orgToday } from '../time';
import type { WorkMode } from '../types';

interface Row {
  employee: { id: string; name: string; employee_code?: string; department?: string; designation?: string };
  records: number;
  present_days: number;
  absent_days: number;
  worked_minutes: number;
  out_of_location_days: number;
}

interface Summary {
  items: Row[];
  total: number;
  page_size: number;
  geofences: string[];
  home_locations: number;
}

const hours = (m: number) => `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`;

/** Attendance of everyone who is on one work-mode policy, for a period. */
export default function PolicyAttendancePage() {
  const today = orgToday();
  const [draft, setDraft] = useState({ mode: 'office' as WorkMode, department_id: '', date_from: `${today.slice(0, 8)}01`, date_to: today });
  const [filters, setFilters] = useState(draft);
  const [page, setPage] = useState(1);
  const departments = useDepartments();
  const q = useQuery({
    queryKey: ['attendance', 'policy-summary', filters, page],
    queryFn: async () => (await http.get<Summary>('/attendance/policy-summary', { params: { ...filters, department_id: filters.department_id || undefined, page, page_size: 25 } })).data,
    placeholderData: (p) => p,
  });
  const invalid = !draft.date_from || !draft.date_to || draft.date_from > draft.date_to;
  const d = q.data;
  const columns: Column<Row>[] = [
    { key: 'code', header: 'Employee ID', cell: (r) => r.employee?.employee_code ?? '—' },
    { key: 'name', header: 'Employee name', cell: (r) => <span className="font-medium text-ink">{r.employee?.name}</span> },
    { key: 'dept', header: 'Department', cell: (r) => r.employee?.department ?? '—' },
    { key: 'des', header: 'Designation', cell: (r) => r.employee?.designation ?? '—' },
    { key: 'rec', header: 'Records', align: 'right', cell: (r) => r.records },
    { key: 'hrs', header: 'Worked hours', align: 'right', cell: (r) => hours(r.worked_minutes) },
    { key: 'pre', header: 'Present days', align: 'right', cell: (r) => r.present_days },
    { key: 'abs', header: 'Absent days', align: 'right', cell: (r) => r.absent_days },
    { key: 'out', header: 'Out of location', align: 'right', cell: (r) => (r.out_of_location_days ? <span className="font-medium text-red-700">{r.out_of_location_days} days</span> : 0) },
    {
      key: 'act',
      header: '',
      align: 'right',
      cell: (r) => (
        <Link to={`/attendance/team?q=${encodeURIComponent(r.employee?.employee_code ?? '')}`} className="whitespace-nowrap text-sm font-medium text-brand-700 hover:underline">
          View details
        </Link>
      ),
    },
  ];
  const mode = WORK_MODE_LABEL[filters.mode];
  return (
    <div>
      <PageHeader title="Policy Attendance" subtitle="Attendance of all employees on one work policy." />
      <Card className="mb-4">
        <form
          className="grid items-end gap-4 sm:grid-cols-2 lg:grid-cols-5"
          onSubmit={(e) => {
            e.preventDefault();
            setPage(1);
            setFilters(draft);
          }}
        >
          <Field label="Policy" htmlFor="pa-mode">
            <Select id="pa-mode" value={draft.mode} onChange={(e) => setDraft({ ...draft, mode: e.target.value as WorkMode })} options={WORK_MODE_OPTIONS} />
          </Field>
          <Field label="Department" htmlFor="pa-dept">
            <Select id="pa-dept" placeholder="All departments" value={draft.department_id} onChange={(e) => setDraft({ ...draft, department_id: e.target.value })} options={toOptions(departments.data)} />
          </Field>
          <Field label="From" htmlFor="pa-from">
            <Input id="pa-from" type="date" max={draft.date_to} value={draft.date_from} onChange={(e) => setDraft({ ...draft, date_from: e.target.value })} />
          </Field>
          <Field label="To" htmlFor="pa-to">
            <Input id="pa-to" type="date" min={draft.date_from} value={draft.date_to} onChange={(e) => setDraft({ ...draft, date_to: e.target.value })} />
          </Field>
          <Button type="submit" disabled={invalid} loading={q.isFetching} className="justify-center">
            Load
          </Button>
        </form>
        {d && (
          <p className="mt-4 flex flex-wrap items-center gap-x-2 gap-y-1 border-t border-slate-100 pt-3 text-sm">
            <MapPin className="h-4 w-4 text-brand-600" aria-hidden />
            <strong>{mode}</strong>
            <span className="text-ink-muted">
              {filters.mode === 'anywhere'
                ? 'No location check'
                : [d.geofences.length ? `Geo-fences: ${d.geofences.join(', ')}` : filters.mode !== 'work_from_home' ? 'No geo-fence set up' : '', ['hybrid', 'work_from_home'].includes(filters.mode) ? `${d.home_locations} home locations registered` : ''].filter(Boolean).join('. ')}
            </span>
          </p>
        )}
      </Card>
      {d && d.total > 0 && d.items.every((r) => !r.records) && (
        <Alert className="mb-4">No attendance is recorded for these employees in this period.</Alert>
      )}
      <DataTable columns={columns} rows={d?.items} rowKey={(r) => r.employee.id} loading={q.isLoading} error={q.error ? apiErrorMessage(q.error) : null} onRetry={() => q.refetch()} page={page} pageSize={d?.page_size} total={d?.total} onPageChange={setPage} empty={<EmptyState title={`Nobody is on the ${mode} policy`} description="Assign work modes under Attendance, Work Modes." />} />
    </div>
  );
}
