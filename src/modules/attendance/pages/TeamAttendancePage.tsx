import { useState } from 'react';
import { ChevronLeft, ChevronRight, Download } from 'lucide-react';
import { Button, Card, EmptyState, ErrorState, FilterBar, Input, PageHeader, SearchInput, Select, Skeleton } from '@/components/ui';
import { toOptions, useDepartments, useFacilities } from '@/api/lookups';
import { apiErrorMessage } from '@/lib/http';
import { cn, dayjs, downloadText, formatTime, toCsv } from '@/lib/utils';
import { useTeamAttendance } from '../api';
import { DAILY_CELL, DAILY_STATUS_LABEL, DAILY_STATUS_OPTIONS, FLAG_LABEL } from '../constants';
import { DayDetailDrawer } from '../components/DayDetailDrawer';
import { EmployeeCell } from '../components/shared';
import { monthEnd, monthStart, orgToday, shiftDate } from '../time';
import type { DailyStatus } from '../types';

const PRESETS = [
  { value: '7', label: 'Last 7 days' },
  { value: '14', label: 'Last 14 days' },
  { value: 'month', label: 'This month' },
  { value: 'prev', label: 'Previous month' },
  { value: 'custom', label: 'Custom range' },
];

function presetRange(p: string): { from: string; to: string } {
  const today = orgToday();
  if (p === 'month') return { from: monthStart(today), to: today };
  if (p === 'prev') {
    const d = dayjs.utc(monthStart(today)).subtract(1, 'day').format('YYYY-MM-DD');
    return { from: monthStart(d), to: monthEnd(d) };
  }
  const n = Number(p) || 14;
  return { from: shiftDate(today, -(n - 1)), to: today };
}

export default function TeamAttendancePage() {
  const [preset, setPreset] = useState('14');
  const [range, setRange] = useState(presetRange('14'));
  const [facility, setFacility] = useState('');
  const [department, setDepartment] = useState('');
  const [status, setStatus] = useState<DailyStatus | ''>('');
  const [q, setQ] = useState(() => new URLSearchParams(window.location.search).get('q') ?? '');
  const [page, setPage] = useState(1);
  const [cell, setCell] = useState<{ emp: string; date: string } | null>(null);
  const facilities = useFacilities();
  const departments = useDepartments(facility || undefined);
  const team = useTeamAttendance({ ...range, facility_id: facility, department_id: department, status, q, page });
  const data = team.data;
  const pageSize = 50;
  const pages = data ? Math.max(1, Math.ceil(data.total / pageSize)) : 1;

  const applyPreset = (p: string) => {
    setPreset(p);
    if (p !== 'custom') setRange(presetRange(p));
    setPage(1);
  };

  const exportCsv = () => {
    if (!data) return;
    const rows = data.rows.map((r) => {
      const o: Record<string, string | number> = { code: r.employee.employee_code, name: r.employee.name, department: r.employee.department ?? '' };
      data.dates.forEach((d) => (o[d] = r.days[d]?.code ?? ''));
      o.present = r.totals.present;
      o.absent = r.totals.absent;
      o.late = r.totals.late;
      o.leave = r.totals.on_leave;
      o.ot = r.totals.ot_hours;
      return o;
    });
    const cols = [
      { key: 'code', label: 'Code' },
      { key: 'name', label: 'Employee' },
      { key: 'department', label: 'Department' },
      ...data.dates.map((d) => ({ key: d, label: d })),
      { key: 'present', label: 'Present' },
      { key: 'absent', label: 'Absent' },
      { key: 'late', label: 'Late' },
      { key: 'leave', label: 'Leave' },
      { key: 'ot', label: 'Approved OT (h)' },
    ];
    downloadText(`team-attendance_${data.from}_${data.to}.csv`, toCsv(rows, cols));
  };

  return (
    <div>
      <PageHeader
        title="Team attendance"
        subtitle="Daily status per employee. Select a cell to see punches, raise a regularisation or correct."
        actions={
          <Button variant="outline" icon={<Download className="h-4 w-4" />} onClick={exportCsv} disabled={!data?.rows.length}>
            Export CSV
          </Button>
        }
      />
      <FilterBar>
        <Select aria-label="Period" value={preset} onChange={(e) => applyPreset(e.target.value)} options={PRESETS} />
        {preset === 'custom' && (
          <>
            <Input type="date" aria-label="From" value={range.from} max={range.to} onChange={(e) => { setRange({ ...range, from: e.target.value }); setPage(1); }} />
            <Input type="date" aria-label="To" value={range.to} min={range.from} max={orgToday()} onChange={(e) => { setRange({ ...range, to: e.target.value }); setPage(1); }} />
          </>
        )}
        <Select aria-label="Facility" value={facility} onChange={(e) => { setFacility(e.target.value); setDepartment(''); setPage(1); }} options={toOptions(facilities.data)} placeholder="All facilities" />
        <Select aria-label="Department" value={department} onChange={(e) => { setDepartment(e.target.value); setPage(1); }} options={toOptions(departments.data)} placeholder="All departments" />
        <Select aria-label="Has status" value={status} onChange={(e) => { setStatus(e.target.value as DailyStatus | ''); setPage(1); }} options={DAILY_STATUS_OPTIONS} placeholder="Any status" />
        <SearchInput value={q} onChange={(v) => { setQ(v); setPage(1); }} placeholder="Search employee…" />
      </FilterBar>

      <Legend />

      <Card padded={false} className="overflow-hidden">
        {team.isLoading ? (
          <div className="space-y-2 p-4">
            {Array.from({ length: 8 }).map((_, i) => (
              <Skeleton key={i} className="h-9 w-full" />
            ))}
          </div>
        ) : team.isError ? (
          <ErrorState message={apiErrorMessage(team.error)} onRetry={() => team.refetch()} />
        ) : !data || data.rows.length === 0 ? (
          <EmptyState title="No attendance to show" description="No employees match these filters in your scope." />
        ) : (
          <div className="overflow-x-auto">
            <table className="min-w-full border-separate border-spacing-0 text-xs">
              <thead>
                <tr className="bg-slate-50">
                  <th scope="col" className="sticky left-0 z-10 min-w-[220px] border-b border-slate-200 bg-slate-50 px-3 py-2 text-left font-semibold uppercase tracking-wide text-ink-muted">
                    Employee
                  </th>
                  {data.dates.map((d) => {
                    const dj = dayjs.utc(d);
                    const weekend = dj.day() === 0;
                    return (
                      <th key={d} scope="col" className={cn('border-b border-slate-200 px-1 py-2 text-center font-medium text-ink-muted', weekend && 'bg-slate-100')}>
                        <div>{dj.format('dd')}</div>
                        <div className="text-ink">{dj.format('DD')}</div>
                      </th>
                    );
                  })}
                  {['P', 'A', 'LT', 'L', 'OT h'].map((h) => (
                    <th key={h} scope="col" className="border-b border-l border-slate-200 px-2 py-2 text-right font-semibold text-ink-muted">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {data.rows.map((r) => (
                  <tr key={r.employee.id} className="hover:bg-slate-50/60">
                    <td className="sticky left-0 z-10 border-b border-slate-100 bg-white px-3 py-1.5">
                      <EmployeeCell emp={r.employee} sub={`${r.employee.employee_code} · ${r.employee.department ?? ''}`} />
                    </td>
                    {data.dates.map((d) => {
                      const c = r.days[d];
                      if (!c) return <td key={d} className="border-b border-slate-100" />;
                      const meta = DAILY_CELL[c.status];
                      const warn = c.flags?.some((f) => ['missing_out', 'flagged_pending', 'out_of_fence'].includes(f));
                      const title = `${DAILY_STATUS_LABEL[c.status]}${c.first_in ? ` · in ${formatTime(c.first_in)}` : ''}${c.last_out ? ` · out ${formatTime(c.last_out)}` : ''}${c.flags?.length ? ` · ${c.flags.map((f) => FLAG_LABEL[f] ?? f).join(', ')}` : ''}`;
                      return (
                        <td key={d} className="border-b border-slate-100 p-0.5 text-center">
                          <button
                            onClick={() => setCell({ emp: r.employee.id, date: d })}
                            title={title}
                            aria-label={`${r.employee.name} ${d}: ${title}`}
                            className={cn('relative h-8 w-9 rounded font-semibold transition hover:ring-2 hover:ring-brand-400', meta.cls)}
                          >
                            {meta.code}
                            {warn && <span className="absolute right-0.5 top-0.5 h-1.5 w-1.5 rounded-full bg-red-500" aria-hidden />}
                          </button>
                        </td>
                      );
                    })}
                    <td className="border-b border-l border-slate-100 px-2 text-right font-medium text-ink">{r.totals.present}</td>
                    <td className="border-b border-slate-100 px-2 text-right text-red-700">{r.totals.absent}</td>
                    <td className="border-b border-slate-100 px-2 text-right text-amber-700">{r.totals.late}</td>
                    <td className="border-b border-slate-100 px-2 text-right text-violet-700">{r.totals.on_leave}</td>
                    <td className="border-b border-slate-100 px-2 text-right">{r.totals.ot_hours || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {data && data.total > pageSize && (
          <div className="flex items-center justify-between border-t border-slate-100 px-4 py-2.5 text-xs text-ink-muted">
            <span>{data.total} employees</span>
            <div className="flex items-center gap-1">
              <Button variant="ghost" size="icon" disabled={page <= 1} onClick={() => setPage(page - 1)} aria-label="Previous page">
                <ChevronLeft className="h-4 w-4" />
              </Button>
              <span>
                Page {page} / {pages}
              </span>
              <Button variant="ghost" size="icon" disabled={page >= pages} onClick={() => setPage(page + 1)} aria-label="Next page">
                <ChevronRight className="h-4 w-4" />
              </Button>
            </div>
          </div>
        )}
      </Card>

      <DayDetailDrawer employeeId={cell?.emp ?? null} date={cell?.date ?? null} onClose={() => setCell(null)} />
    </div>
  );
}

function Legend() {
  const items: DailyStatus[] = ['present', 'late', 'early_out', 'half_day', 'absent', 'on_leave', 'weekly_off', 'in_progress', 'not_yet_in'];
  return (
    <div className="mb-3 flex flex-wrap items-center gap-2 text-xs text-ink-muted">
      {items.map((s) => (
        <span key={s} className="inline-flex items-center gap-1">
          <span className={cn('inline-flex h-5 w-7 items-center justify-center rounded font-semibold', DAILY_CELL[s].cls)}>{DAILY_CELL[s].code}</span>
          {DAILY_STATUS_LABEL[s]}
        </span>
      ))}
      <span className="inline-flex items-center gap-1">
        <span className="h-1.5 w-1.5 rounded-full bg-red-500" aria-hidden /> needs attention
      </span>
    </div>
  );
}
