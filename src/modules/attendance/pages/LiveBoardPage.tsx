import { useMemo, useState } from 'react';
import { AlertTriangle, CheckCircle2, Clock, LogOut, Pause, Play, RefreshCw, UserX, Umbrella, Users } from 'lucide-react';
import { Badge, Button, Card, DataTable, EmptyState, ErrorState, FilterBar, PageHeader, ProgressBar, SearchInput, Select, Skeleton, StatCard, Tabs, type Column } from '@/components/ui';
import { toOptions, useDepartments, useFacilities } from '@/api/lookups';
import { apiErrorMessage } from '@/lib/http';
import { cn, formatTime } from '@/lib/utils';
import { useLiveBoard } from '../api';
import { LIVE_STATUS_LABEL, WORK_MODE_LABEL, WORK_MODE_OPTIONS } from '../constants';
import { EmployeeCell, LiveStatusBadge, ShiftLabel, SourceChip } from '../components/shared';
import type { LiveDepartment, LiveStaff, LiveStatus } from '../types';

const SHIFT_OPTIONS = [
  { value: 'M', label: 'Morning (07–15)' },
  { value: 'G', label: 'General (09–17:30)' },
  { value: 'E', label: 'Evening (15–23)' },
  { value: 'N', label: 'Night (21–07)' },
];

export default function LiveBoardPage() {
  const [facility, setFacility] = useState('');
  const [department, setDepartment] = useState('');
  const [shift, setShift] = useState('');
  const [mode, setMode] = useState('');
  const [q, setQ] = useState('');
  const [tab, setTab] = useState<'all' | LiveStatus>('all');
  const [paused, setPaused] = useState(false);
  const facilities = useFacilities();
  const departments = useDepartments(facility || undefined);
  const live = useLiveBoard({ facility_id: facility, department_id: department, shift, work_mode: mode }, paused ? false : 30_000);
  const data = live.data;

  const staff = useMemo(() => {
    let s = data?.staff ?? [];
    if (tab !== 'all') s = s.filter((x) => x.status === tab);
    if (q) s = s.filter((x) => `${x.employee.name} ${x.employee.employee_code}`.toLowerCase().includes(q.toLowerCase()));
    const order: LiveStatus[] = ['absent', 'late', 'present', 'not_yet_in', 'on_leave', 'checked_out', 'off_duty'];
    return s.slice().sort((a, b) => order.indexOf(a.status) - order.indexOf(b.status) || a.employee.name.localeCompare(b.employee.name));
  }, [data, tab, q]);

  const deptName = (id: string) => data?.departments.find((d) => d.department_id === id)?.department_name ?? '';
  const t = data?.totals;
  const columns: Column<LiveStaff>[] = [
    { key: 'emp', header: 'Employee', cell: (r) => <EmployeeCell emp={r.employee} /> },
    { key: 'dept', header: 'Department', cell: (r) => deptName(r.department_id) },
    { key: 'shift', header: 'Shift', cell: (r) => <ShiftLabel shift={r.shift} /> },
    { key: 'status', header: 'Status', cell: (r) => (
      <div className="flex flex-wrap items-center gap-1.5">
        <LiveStatusBadge status={r.status} />
        {r.late_minutes ? <span className="text-xs text-amber-700">+{r.late_minutes} min</span> : null}
        {r.flagged && <Badge tone="amber">Flagged punch</Badge>}
      </div>
    ) },
    { key: 'in', header: 'In', cell: (r) => (r.first_in ? formatTime(r.first_in) : '—') },
    { key: 'out', header: 'Out', cell: (r) => (r.last_out ? formatTime(r.last_out) : '—') },
    { key: 'src', header: 'Source', cell: (r) => <SourceChip source={r.source} /> },
    { key: 'mode', header: 'Work mode', cell: (r) => WORK_MODE_LABEL[r.work_mode] },
  ];

  return (
    <div>
      <PageHeader
        title="Live attendance board"
        subtitle={
          data ? (
            <span>
              As of {formatTime(data.as_of)} · {paused ? 'auto-refresh paused' : 'refreshes every 30 s'}
              {live.isFetching && ' · updating…'}
            </span>
          ) : (
            'Who is on duty right now, against required coverage'
          )
        }
        actions={
          <>
            <Button variant="outline" icon={paused ? <Play className="h-4 w-4" /> : <Pause className="h-4 w-4" />} onClick={() => setPaused((p) => !p)}>
              {paused ? 'Resume' : 'Pause'}
            </Button>
            <Button variant="outline" icon={<RefreshCw className={cn('h-4 w-4', live.isFetching && 'animate-spin')} />} onClick={() => live.refetch()}>
              Refresh
            </Button>
          </>
        }
      />

      <FilterBar>
        <Select aria-label="Facility" value={facility} onChange={(e) => { setFacility(e.target.value); setDepartment(''); }} options={toOptions(facilities.data)} placeholder="All facilities" />
        <Select aria-label="Department" value={department} onChange={(e) => setDepartment(e.target.value)} options={toOptions(departments.data)} placeholder="All departments" />
        <Select aria-label="Shift" value={shift} onChange={(e) => setShift(e.target.value)} options={SHIFT_OPTIONS} placeholder="All shifts" />
        <Select aria-label="Work mode" value={mode} onChange={(e) => setMode(e.target.value)} options={WORK_MODE_OPTIONS} placeholder="All work modes" />
      </FilterBar>

      {live.isError && !data ? (
        <Card>
          <ErrorState message={apiErrorMessage(live.error)} onRetry={() => live.refetch()} />
        </Card>
      ) : (
        <>
          <div className="mb-6 grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
            {!t ? (
              Array.from({ length: 6 }).map((_, i) => <Skeleton key={i} className="h-[84px]" />)
            ) : (
              <>
                <StatCard label="Present" value={t.present} icon={CheckCircle2} tone="green" onClick={() => setTab('present')} />
                <StatCard label="Late" value={t.late} icon={Clock} tone="amber" onClick={() => setTab('late')} />
                <StatCard label="Absent / no-show" value={t.absent} icon={UserX} tone="red" onClick={() => setTab('absent')} />
                <StatCard label="On leave" value={t.on_leave} icon={Umbrella} tone="purple" onClick={() => setTab('on_leave')} />
                <StatCard label="Not yet in" value={t.not_yet_in} icon={Users} tone="gray" onClick={() => setTab('not_yet_in')} />
                <StatCard label="Checked out" value={t.checked_out} icon={LogOut} tone="blue" onClick={() => setTab('checked_out')} />
              </>
            )}
          </div>

          <h2 className="mb-3 text-sm font-semibold text-ink">Coverage by department</h2>
          {!data ? (
            <div className="mb-6 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
              {Array.from({ length: 4 }).map((_, i) => (
                <Skeleton key={i} className="h-32" />
              ))}
            </div>
          ) : data.departments.length === 0 ? (
            <Card className="mb-6">
              <EmptyState title="No staff in scope" description="Adjust the filters, or check your data scope." />
            </Card>
          ) : (
            <div className="mb-6 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
              {data.departments.map((d) => (
                <CoverageCard key={d.department_id} d={d} active={department === d.department_id} onClick={() => setDepartment(department === d.department_id ? '' : d.department_id)} />
              ))}
            </div>
          )}

          <Tabs
            className="mb-4"
            value={tab}
            onChange={(k) => setTab(k as typeof tab)}
            tabs={[
              { key: 'all', label: 'All', count: data?.staff.length },
              ...(['present', 'late', 'absent', 'not_yet_in', 'on_leave', 'checked_out', 'off_duty'] as LiveStatus[]).map((s) => ({ key: s, label: LIVE_STATUS_LABEL[s], count: t?.[s] })),
            ]}
          />
          <FilterBar>
            <SearchInput value={q} onChange={setQ} placeholder="Search staff…" className="max-w-xs" />
          </FilterBar>
          <DataTable
            columns={columns}
            rows={staff}
            rowKey={(r) => r.employee.id}
            loading={live.isLoading}
            dense
            empty={<EmptyState title="No one in this status" description="Try another tab or clear the filters." />}
          />
        </>
      )}
    </div>
  );
}

function CoverageCard({ d, active, onClick }: { d: LiveDepartment; active: boolean; onClick: () => void }) {
  const asserted = d.required !== null;
  return (
    <button
      onClick={onClick}
      aria-pressed={active}
      className={cn(
        'rounded-xl border bg-white p-4 text-left shadow-card transition hover:border-brand-300',
        active ? 'border-brand-500 ring-2 ring-brand-500/20' : d.below_minimum ? 'border-red-300' : 'border-slate-200',
      )}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="truncate text-sm font-semibold text-ink">{d.department_name}</p>
          <p className="text-xs text-ink-muted">{d.active_shift ? `${d.active_shift.name} shift on now` : 'No shift active now'}</p>
        </div>
        {d.below_minimum ? (
          <Badge tone="red" icon={<AlertTriangle className="h-3 w-3" aria-hidden />}>Below minimum</Badge>
        ) : asserted ? (
          <Badge tone="green" icon={<CheckCircle2 className="h-3 w-3" aria-hidden />}>Covered</Badge>
        ) : null}
      </div>
      {asserted ? (
        <>
          <p className="mt-3 text-2xl font-semibold text-ink">
            {d.present}
            <span className="text-sm font-normal text-ink-muted"> / {d.required} required</span>
          </p>
          <div className="mt-2">
            <ProgressBar value={d.present} max={d.required ?? 1} tone={d.below_minimum ? 'red' : 'green'} label={`${d.department_name} coverage`} />
          </div>
        </>
      ) : (
        <p className="mt-3 text-xs text-ink-muted">Coverage not asserted — no roster requirement for this slot ({d.present} present).</p>
      )}
      <p className="mt-2 text-xs text-ink-muted">
        {d.late} late · {d.absent} absent · {d.on_leave} leave · {d.not_yet_in} not yet in
      </p>
    </button>
  );
}
