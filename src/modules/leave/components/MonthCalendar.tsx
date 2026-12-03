import { AlertTriangle } from 'lucide-react';
import { Avatar, EmptyState } from '@/components/ui';
import { cn, dayjs } from '@/lib/utils';
import type { TeamCalendar, TeamCalendarEntry } from '../types';
import { SWATCH, toneOf } from './shared';

/** People × days grid of who is off. Shows only off dates + type (never reasons). */
export function MonthCalendar({ data, month }: { data: TeamCalendar; month: string }) {
  const start = dayjs(month).startOf('month');
  const days = Array.from({ length: start.daysInMonth() }, (_, i) => start.add(i, 'day').format('YYYY-MM-DD'));
  const people = new Map<string, { name: string; dept?: string; entries: TeamCalendarEntry[] }>();
  data.entries.forEach((e) => {
    const p = people.get(e.employee.id) ?? { name: e.employee.name, dept: e.employee.department, entries: [] };
    p.entries.push(e);
    people.set(e.employee.id, p);
  });
  const holidays = new Map(data.holidays.map((h) => [h.date, h]));
  const conc = new Map<string, string[]>();
  data.concurrency.forEach((c) => conc.set(c.date, [...(conc.get(c.date) ?? []), `${c.count} ${c.cadre}s off in ${c.department} (limit ${c.limit})`]));

  if (!people.size) return <EmptyState title="No one is off this month" description="Approved and pending leave in your scope will appear here." />;

  return (
    <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white shadow-card">
      <table className="min-w-full border-collapse text-xs" aria-label={`Team leave calendar for ${start.format('MMMM YYYY')}`}>
        <thead>
          <tr className="bg-slate-50">
            <th scope="col" className="sticky left-0 z-10 min-w-[180px] bg-slate-50 px-3 py-2 text-left font-semibold text-ink-muted">
              Staff
            </th>
            {days.map((d) => {
              const h = holidays.get(d);
              const we = [0, 6].includes(dayjs(d).day());
              const warn = conc.get(d);
              return (
                <th key={d} scope="col" title={[h ? `${h.name} (${h.type})` : '', ...(warn ?? [])].filter(Boolean).join(' · ') || undefined} className={cn('min-w-[30px] px-0.5 py-1.5 text-center font-medium', we ? 'text-ink-muted' : 'text-ink-soft', h && 'bg-violet-50 text-violet-700')}>
                  <div>{dayjs(d).format('dd').charAt(0)}</div>
                  <div className="font-semibold">{dayjs(d).date()}</div>
                  {warn && (
                    <>
                      <AlertTriangle className="mx-auto h-3 w-3 text-amber-600" aria-hidden />
                      <span className="sr-only">Concurrency warning: {warn.join('; ')}</span>
                    </>
                  )}
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {[...people.entries()].map(([id, p]) => (
            <tr key={id}>
              <th scope="row" className="sticky left-0 z-10 bg-white px-3 py-1.5 text-left font-normal">
                <span className="flex items-center gap-2">
                  <Avatar name={p.name} size="sm" />
                  <span className="min-w-0">
                    <span className="block truncate text-ink">{p.name}</span>
                    <span className="block truncate text-[10px] text-ink-muted">{p.dept}</span>
                  </span>
                </span>
              </th>
              {days.map((d) => {
                const e = p.entries.find((x) => x.start_date <= d && x.end_date >= d);
                const h = holidays.has(d);
                if (!e) return <td key={d} className={cn('h-9 border-l border-slate-50', h && 'bg-violet-50/60', [0, 6].includes(dayjs(d).day()) && 'bg-slate-50/60')} />;
                const label = `${p.name}: ${e.type_name}${e.half_day ? ' (half-day)' : ''}, ${e.status} — ${dayjs(d).format('DD MMM')}`;
                return (
                  <td key={d} className="h-9 border-l border-slate-50 p-0.5">
                    <span
                      tabIndex={0}
                      title={label}
                      aria-label={label}
                      className={cn(
                        'flex h-7 items-center justify-center rounded text-[10px] font-semibold focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500',
                        SWATCH[toneOf(e.color)],
                        e.status === 'pending' && 'bg-[repeating-linear-gradient(45deg,transparent,transparent_3px,rgba(255,255,255,.6)_3px,rgba(255,255,255,.6)_6px)] ring-1 ring-inset ring-amber-400',
                      )}
                    >
                      {e.half_day ? '½' : e.type_code === 'LEAVE' ? 'L' : e.type_code.slice(0, 2)}
                    </span>
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
      <div className="flex flex-wrap items-center gap-4 border-t border-slate-100 px-3 py-2 text-[11px] text-ink-muted">
        <span className="inline-flex items-center gap-1">
          <span className="h-3 w-3 rounded bg-violet-100" /> Public / optional holiday
        </span>
        <span className="inline-flex items-center gap-1">
          <span className="h-3 w-3 rounded ring-1 ring-amber-400" /> Pending (striped)
        </span>
        <span className="inline-flex items-center gap-1">
          <AlertTriangle className="h-3 w-3 text-amber-600" /> Concurrency limit reached
        </span>
        <span>½ = half-day</span>
      </div>
    </div>
  );
}
