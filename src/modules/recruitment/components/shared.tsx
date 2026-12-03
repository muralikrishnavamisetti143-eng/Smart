import type { ReactNode } from 'react';
import { Star, Copy, History, AlertTriangle, CheckCircle2 } from 'lucide-react';
import { Badge, Card, ProgressBar, Skeleton } from '@/components/ui';
import { cn, titleCase } from '@/lib/utils';
import type { Application, Requisition, Stage } from '../types';

export const STAGE_LABEL: Record<Stage, string> = {
  applied: 'Applied',
  screened: 'Screened',
  interview: 'Interview',
  selected: 'Selected',
  offer: 'Offer',
  hired: 'Hired',
};

export const SOURCE_OPTIONS = [
  { value: 'careers_page', label: 'Careers page' },
  { value: 'referral', label: 'Employee referral' },
  { value: 'linkedin', label: 'LinkedIn' },
  { value: 'naukri', label: 'Naukri' },
  { value: 'walk_in', label: 'Walk-in' },
  { value: 'agency', label: 'Agency' },
  { value: 'manual', label: 'Other / manual' },
];

export const CHANNEL_OPTIONS = [
  { value: 'careers_page', label: 'Careers page' },
  { value: 'referral', label: 'Internal referral' },
  { value: 'linkedin', label: 'LinkedIn' },
  { value: 'naukri', label: 'Naukri' },
  { value: 'indeed', label: 'Indeed' },
];

export const sourceLabel = (s?: string | null) => SOURCE_OPTIONS.find((o) => o.value === s)?.label ?? titleCase(s);

export const EMPLOYMENT_TYPE_OPTIONS = [
  { value: 'permanent', label: 'Permanent' },
  { value: 'contract', label: 'Contract' },
  { value: 'visiting_consultant', label: 'Visiting consultant' },
  { value: 'locum', label: 'Locum' },
  { value: 'intern', label: 'Intern' },
  { value: 'outsourced', label: 'Outsourced' },
];

export function RatingStars({ value, onChange, size = 'sm' }: { value?: number | null; onChange?: (n: number) => void; size?: 'sm' | 'md' }) {
  const s = size === 'sm' ? 'h-3.5 w-3.5' : 'h-5 w-5';
  return (
    <span className="inline-flex items-center gap-0.5" aria-label={value ? `Rating ${value} of 5` : 'Not rated'}>
      {[1, 2, 3, 4, 5].map((n) => {
        const filled = (value ?? 0) >= n;
        const icon = <Star className={cn(s, filled ? 'fill-amber-400 text-amber-400' : 'text-slate-300')} aria-hidden />;
        return onChange ? (
          <button key={n} type="button" onClick={() => onChange(n)} className="rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500" aria-label={`Rate ${n} of 5`}>
            {icon}
          </button>
        ) : (
          <span key={n}>{icon}</span>
        );
      })}
    </span>
  );
}

export function CandidateFlags({ flags }: { flags: Application['flags'] }) {
  if (!flags.duplicate && !flags.rehire) return null;
  return (
    <span className="inline-flex flex-wrap gap-1">
      {flags.duplicate && (
        <Badge tone="amber" icon={<Copy className="h-3 w-3" aria-hidden />}>
          Possible duplicate
        </Badge>
      )}
      {flags.rehire && (
        <Badge tone="purple" icon={<History className="h-3 w-3" aria-hidden />}>
          Former employee — rehire
        </Badge>
      )}
    </span>
  );
}

export function BudgetIndicator({ budget, compact }: { budget: Requisition['budget']; compact?: boolean }) {
  const total = budget.current + budget.in_pipeline + budget.requested;
  const tone = budget.over_budget ? 'red' : total >= budget.sanctioned ? 'amber' : 'green';
  if (compact) {
    return budget.over_budget ? (
      <Badge tone="red" icon={<AlertTriangle className="h-3 w-3" aria-hidden />}>
        Over budget {total}/{budget.sanctioned}
      </Badge>
    ) : (
      <Badge tone="green" icon={<CheckCircle2 className="h-3 w-3" aria-hidden />}>
        Within budget {total}/{budget.sanctioned}
      </Badge>
    );
  }
  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between text-xs">
        <span className="font-medium text-ink-soft">Headcount vs sanctioned</span>
        <span className={cn('font-semibold', budget.over_budget ? 'text-red-600' : 'text-ink')}>
          {total} / {budget.sanctioned}
        </span>
      </div>
      <ProgressBar value={total} max={Math.max(budget.sanctioned, total)} tone={tone} label="Headcount vs sanctioned" />
      <p className="text-xs text-ink-muted">
        {budget.current} on roll · {budget.in_pipeline} in other open requisitions · {budget.requested} requested here
      </p>
      {budget.over_budget && (
        <p className="flex items-center gap-1 text-xs font-medium text-red-700">
          <AlertTriangle className="h-3.5 w-3.5" aria-hidden /> OVER_BUDGET — a documented override is required for approval.
        </p>
      )}
    </div>
  );
}

export function PageSkeleton({ rows = 3 }: { rows?: number }) {
  return (
    <div className="space-y-4">
      <Skeleton className="h-8 w-64" />
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {Array.from({ length: 4 }).map((_, i) => (
          <Skeleton key={i} className="h-24" />
        ))}
      </div>
      {Array.from({ length: rows }).map((_, i) => (
        <Skeleton key={i} className="h-40" />
      ))}
    </div>
  );
}

export function Section({ title, actions, children, className }: { title: ReactNode; actions?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <Card className={className}>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-ink">{title}</h3>
        {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
      </div>
      {children}
    </Card>
  );
}

/** Field-error helper for API 422 responses. */
export function fieldErrors(err: unknown): Record<string, string> {
  return ((err as { response?: { data?: { error?: { field_errors?: Record<string, string> } } } })?.response?.data?.error?.field_errors ?? {}) as Record<string, string>;
}
