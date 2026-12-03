import { useState } from 'react';
import { ChevronLeft, ChevronRight, Download } from 'lucide-react';
import { useDepartments, toOptions } from '@/api/lookups';
import { Alert, Button, ErrorState, FilterBar, Select, Skeleton } from '@/components/ui';
import { apiErrorMessage } from '@/lib/http';
import { dayjs, downloadText, toCsv } from '@/lib/utils';
import { useTeamCalendar } from '../api';
import { MonthCalendar } from './MonthCalendar';

export function TeamCalendarView({ showDepartmentFilter = false, showConcurrency = true }: { showDepartmentFilter?: boolean; showConcurrency?: boolean }) {
  const [month, setMonth] = useState(dayjs().startOf('month').format('YYYY-MM-DD'));
  const [dept, setDept] = useState('');
  const deps = useDepartments();
  const from = month;
  const to = dayjs(month).endOf('month').format('YYYY-MM-DD');
  const q = useTeamCalendar({ from, to, department_id: dept || undefined });

  const exportCsv = () => {
    if (!q.data) return;
    const rows = q.data.entries.map((e) => ({ employee: e.employee.name, code: e.employee.employee_code, department: e.employee.department ?? '', type: e.type_name, status: e.status, from: e.start_date, to: e.end_date, half_day: e.half_day ? 'yes' : '' }));
    downloadText(
      `team-leave-${dayjs(month).format('YYYY-MM')}.csv`,
      toCsv(rows, [
        { key: 'employee', label: 'Employee' },
        { key: 'code', label: 'Code' },
        { key: 'department', label: 'Department' },
        { key: 'type', label: 'Leave type' },
        { key: 'status', label: 'Status' },
        { key: 'from', label: 'From' },
        { key: 'to', label: 'To' },
        { key: 'half_day', label: 'Half-day' },
      ]),
    );
  };

  return (
    <div>
      <FilterBar className="justify-between">
        <div className="flex items-center gap-1">
          <Button variant="outline" size="icon" aria-label="Previous month" onClick={() => setMonth(dayjs(month).subtract(1, 'month').format('YYYY-MM-DD'))}>
            <ChevronLeft className="h-4 w-4" />
          </Button>
          <span className="min-w-[130px] text-center text-sm font-semibold text-ink" aria-live="polite">
            {dayjs(month).format('MMMM YYYY')}
          </span>
          <Button variant="outline" size="icon" aria-label="Next month" onClick={() => setMonth(dayjs(month).add(1, 'month').format('YYYY-MM-DD'))}>
            <ChevronRight className="h-4 w-4" />
          </Button>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {showDepartmentFilter && <Select aria-label="Department" value={dept} onChange={(e) => setDept(e.target.value)} placeholder="All departments in scope" options={toOptions(deps.data)} className="w-56" />}
          <Button variant="outline" icon={<Download className="h-4 w-4" />} onClick={exportCsv} disabled={!q.data?.entries.length}>
            Export CSV
          </Button>
        </div>
      </FilterBar>
      {q.isLoading ? (
        <Skeleton className="h-72" />
      ) : q.isError ? (
        <ErrorState message={apiErrorMessage(q.error)} onRetry={() => q.refetch()} />
      ) : q.data ? (
        <div className="space-y-3">
          {showConcurrency && q.data.concurrency.length > 0 && (
            <Alert tone="amber" title={`Concurrency warnings on ${new Set(q.data.concurrency.map((c) => c.date)).size} day(s)`}>
              <ul className="mt-1 list-disc space-y-0.5 pl-4">
                {q.data.concurrency.slice(0, 6).map((c) => (
                  <li key={c.date + c.department_id + c.cadre}>
                    {dayjs(c.date).format('ddd DD MMM')}: {c.count} {c.cadre}s off in {c.department} (limit {c.limit})
                  </li>
                ))}
                {q.data.concurrency.length > 6 && <li>…and {q.data.concurrency.length - 6} more</li>}
              </ul>
            </Alert>
          )}
          <MonthCalendar data={q.data} month={month} />
        </div>
      ) : null}
    </div>
  );
}
