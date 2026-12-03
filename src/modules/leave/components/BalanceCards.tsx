import { Lock } from 'lucide-react';
import { Badge, Card, ProgressBar, Skeleton } from '@/components/ui';
import { cn } from '@/lib/utils';
import type { LeaveBalance } from '../types';
import { fmtNum, toneOf } from './shared';

/** Balance cards with accrued / used / pending breakdown. */
export function BalanceCards({ balances, loading, showIneligible = false, onSelect, selected }: { balances?: LeaveBalance[]; loading?: boolean; showIneligible?: boolean; onSelect?: (code: string) => void; selected?: string }) {
  if (loading)
    return (
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {Array.from({ length: 4 }).map((_, i) => (
          <Skeleton key={i} className="h-32" />
        ))}
      </div>
    );
  const rows = (balances ?? []).filter((b) => showIneligible || b.eligible || b.balance !== 0 || b.type_code === 'LWP');
  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
      {rows.map((b) => {
        const max = Math.max(b.accrued, b.entitlement, b.available, 1);
        const low = b.paid && b.eligible && b.type_code !== 'LWP' && b.available <= 1 && b.accrued > 0;
        const Comp = onSelect ? 'button' : 'div';
        return (
          <Comp key={b.type_code} onClick={onSelect ? () => onSelect(b.type_code) : undefined} className={cn('text-left', onSelect && 'rounded-xl focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500')}>
            <Card className={cn('h-full', selected === b.type_code && 'border-brand-400 ring-1 ring-brand-400', !b.eligible && 'bg-slate-50')}>
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium text-ink">{b.type_name}</p>
                  <Badge tone={toneOf(b.color)} className="mt-1">
                    {b.type_code}
                  </Badge>
                </div>
                <div className="text-right">
                  {b.type_code === 'LWP' ? (
                    <p className="text-xs text-ink-muted">No balance needed</p>
                  ) : (
                    <>
                      <p className={cn('text-2xl font-semibold', b.available < 0 ? 'text-red-600' : 'text-ink')}>{fmtNum(b.available)}</p>
                      <p className="text-[11px] text-ink-muted">available</p>
                    </>
                  )}
                </div>
              </div>
              {!b.eligible ? (
                <p className="mt-3 flex items-center gap-1 text-xs text-ink-muted">
                  <Lock className="h-3 w-3" aria-hidden /> {b.ineligible_reason ?? 'Not eligible'}
                </p>
              ) : b.type_code !== 'LWP' ? (
                <>
                  <div className="mt-3">
                    <ProgressBar value={Math.max(0, b.available)} max={max} tone={low ? 'amber' : 'green'} label={`${b.type_name} available`} />
                  </div>
                  <dl className="mt-2 grid grid-cols-3 gap-1 text-[11px] text-ink-muted">
                    <div>
                      <dt>Accrued</dt>
                      <dd className="font-medium text-ink-soft">{fmtNum(b.accrued)}</dd>
                    </div>
                    <div>
                      <dt>Used</dt>
                      <dd className="font-medium text-ink-soft">{fmtNum(b.used)}</dd>
                    </div>
                    <div>
                      <dt>Pending</dt>
                      <dd className="font-medium text-ink-soft">{fmtNum(b.pending)}</dd>
                    </div>
                  </dl>
                  {low && <p className="mt-2 text-[11px] font-medium text-amber-700">Low balance</p>}
                  {b.allow_negative && <p className="mt-1 text-[11px] text-ink-muted">May go negative up to {b.negative_limit}</p>}
                </>
              ) : (
                <p className="mt-3 text-xs text-ink-muted">Unpaid — treated as loss of pay.</p>
              )}
            </Card>
          </Comp>
        );
      })}
    </div>
  );
}
