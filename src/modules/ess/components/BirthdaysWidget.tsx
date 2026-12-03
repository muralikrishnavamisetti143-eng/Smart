/**
 * "Birthdays today / this week" card for the dashboard (§31.6).
 * Shows day and month only — the year of birth is never exposed. Respects each colleague's visibility preference (server-side).
 */
import { Link } from 'react-router-dom';
import { Cake, PartyPopper, Settings2 } from 'lucide-react';
import { Avatar, Button, Card, CardHeader, Skeleton } from '@/components/ui';
import { apiErrorMessage } from '@/lib/http';
import { useBirthdays } from '../api';
import type { BirthdayEntry } from '../types';

function Row({ b }: { b: BirthdayEntry }) {
  return (
    <li className="flex items-center gap-3 py-2">
      <Avatar name={b.name} size="sm" />
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-medium text-ink">{b.name}</p>
        <p className="truncate text-xs text-ink-muted">{[b.designation, b.department].filter(Boolean).join(' · ')}</p>
      </div>
      <span className={b.is_today ? 'rounded-full bg-amber-50 px-2 py-0.5 text-xs font-semibold text-amber-800' : 'whitespace-nowrap text-xs text-ink-muted'}>
        {b.is_today ? 'Today' : `${b.day_month}${b.days_away === 1 ? ' · tomorrow' : ''}`}
      </span>
    </li>
  );
}

export function BirthdaysWidget({ className }: { className?: string }) {
  const q = useBirthdays();
  return (
    <Card className={className}>
      <CardHeader
        title={
          <span className="flex items-center gap-2">
            <Cake className="h-4 w-4 text-amber-500" aria-hidden /> Birthdays
          </span>
        }
        subtitle="Today and the next 7 days"
        actions={
          <Link to="/me/settings#birthday" className="rounded-md p-1 text-ink-muted hover:bg-slate-100 hover:text-ink" aria-label="Birthday preferences" title="Your birthday preferences">
            <Settings2 className="h-4 w-4" />
          </Link>
        }
      />
      {q.isLoading && (
        <div className="space-y-3">
          <Skeleton className="h-8 w-full" />
          <Skeleton className="h-8 w-full" />
        </div>
      )}
      {q.isError && (
        <div className="text-sm text-ink-muted">
          {apiErrorMessage(q.error, "Couldn't load birthdays.")}{' '}
          <Button variant="ghost" size="sm" onClick={() => q.refetch()}>
            Retry
          </Button>
        </div>
      )}
      {q.data && (
        <>
          {q.data.today.length > 0 && (
            <div className="mb-2 rounded-lg bg-amber-50/60 px-3 py-1">
              <p className="flex items-center gap-1.5 pt-1.5 text-xs font-semibold text-amber-800">
                <PartyPopper className="h-3.5 w-3.5" aria-hidden /> Today
              </p>
              <ul className="divide-y divide-amber-100">
                {q.data.today.map((b) => (
                  <Row key={b.employee_id} b={b} />
                ))}
              </ul>
            </div>
          )}
          {q.data.upcoming.length > 0 && (
            <ul className="divide-y divide-slate-100">
              {q.data.upcoming.map((b) => (
                <Row key={b.employee_id} b={b} />
              ))}
            </ul>
          )}
          {q.data.today.length === 0 && q.data.upcoming.length === 0 && (
            <div className="py-3 text-center">
              <p className="text-sm text-ink-muted">No birthdays this week.</p>
              {q.data.next_upcoming && (
                <p className="mt-1 text-xs text-ink-muted">
                  Next up: <span className="font-medium text-ink-soft">{q.data.next_upcoming.name}</span> on {q.data.next_upcoming.day_month}
                </p>
              )}
            </div>
          )}
        </>
      )}
    </Card>
  );
}

export default BirthdaysWidget;
