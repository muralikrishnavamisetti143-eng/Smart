import { CalendarClock } from 'lucide-react';
import { Alert, StatusBadge } from '@/components/ui';
import { dayjs } from '@/lib/utils';
import type { RosterImpactView } from '../types';

/** Applicant's rostered shifts for the leave dates + coverage-impact banner. */
export function CoverageImpact({ impact, compact }: { impact?: RosterImpactView | null; compact?: boolean }) {
  if (!impact) return null;
  const { shifts, below_min, warnings, has_roster } = impact;
  return (
    <div className="space-y-3">
      {below_min.length > 0 && (
        <Alert tone="red" title="Coverage impact: approving will drop shifts below minimum">
          {below_min.map((s) => `${dayjs(s.date).format('ddd DD MMM')} ${s.shift_name}`).join(', ')}. Arrange cover or raise open shifts when approving.
        </Alert>
      )}
      {below_min.length === 0 && warnings.length > 0 && (
        <Alert tone="amber" title="Coverage warning">
          Approving leaves {warnings.map((s) => `${dayjs(s.date).format('ddd DD MMM')} ${s.shift_name}`).join(', ')} at minimum staffing / below nurse-to-bed ratio.
        </Alert>
      )}
      {shifts.length === 0 ? (
        <p className="flex items-center gap-2 text-sm text-ink-muted">
          <CalendarClock className="h-4 w-4" aria-hidden />
          {has_roster ? 'No rostered shifts on these dates.' : 'No roster exists for these dates — coverage impact is informational only.'}
        </p>
      ) : (
        <div className="overflow-hidden rounded-lg border border-slate-200">
          <table className="min-w-full divide-y divide-slate-100 text-sm">
            <thead className="bg-slate-50 text-left text-xs font-semibold uppercase tracking-wide text-ink-muted">
              <tr>
                <th className="px-3 py-2">Date</th>
                <th className="px-3 py-2">Shift</th>
                {!compact && <th className="px-3 py-2">Roster</th>}
                <th className="px-3 py-2">Coverage if approved</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {shifts.map((s) => (
                <tr key={s.assignment_id}>
                  <td className="whitespace-nowrap px-3 py-2 text-ink-soft">{dayjs(s.date).format('ddd DD MMM')}</td>
                  <td className="px-3 py-2 text-ink-soft">
                    {s.shift_name} <span className="text-xs text-ink-muted">{s.time}</span>
                  </td>
                  {!compact && (
                    <td className="px-3 py-2">
                      <StatusBadge status={s.roster_status} />
                    </td>
                  )}
                  <td className="px-3 py-2">
                    {s.coverage_after.state === 'none' ? (
                      <span className="text-xs text-ink-muted">No coverage rule</span>
                    ) : (
                      <span className="flex flex-wrap items-center gap-2">
                        <StatusBadge status={s.coverage_after.state} label={s.coverage_after.state === 'below_min' ? 'Below min' : s.coverage_after.state === 'warning' ? 'Warning' : 'OK'} />
                        <span className="text-xs text-ink-muted">
                          {s.coverage_after.assigned}/{s.coverage_after.required}
                        </span>
                      </span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
