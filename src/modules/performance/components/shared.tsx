import type { ReactNode } from 'react';
import { EyeOff, Lock, ShieldAlert, Star } from 'lucide-react';
import { Badge, ErrorState, Skeleton, StatusBadge, type Tone } from '@/components/ui';
import { apiErrorMessage } from '@/lib/http';
import { cn } from '@/lib/utils';
import type { AppraisalStage, CycleStatus, RatingScale, TrainingRecord } from '../types';
import { STAGE_LABELS } from '../types';

/** Loading / error wrapper for non-table views. */
export function QueryBlock({ isLoading, error, onRetry, children, rows = 3 }: { isLoading: boolean; error: unknown; onRetry?: () => void; children: ReactNode; rows?: number }) {
  if (isLoading)
    return (
      <div className="space-y-3">
        {Array.from({ length: rows }).map((_, i) => (
          <Skeleton key={i} className="h-20 w-full" />
        ))}
      </div>
    );
  if (error) return <ErrorState message={apiErrorMessage(error)} onRetry={onRetry} />;
  return <>{children}</>;
}

const STAGE_TONE: Record<AppraisalStage, Tone> = {
  self: 'gray',
  manager: 'amber',
  feedback: 'blue',
  calibration: 'purple',
  signoff: 'teal',
  acknowledgement: 'teal',
  completed: 'green',
};

export function StageBadge({ stage }: { stage: AppraisalStage }) {
  return <StatusBadge status={stage} label={STAGE_LABELS[stage]} tone={STAGE_TONE[stage]} />;
}

export function CycleStatusBadge({ status }: { status: CycleStatus }) {
  if (status === 'locked' || status === 'closed')
    return (
      <Badge tone="purple" icon={<Lock className="h-3 w-3" aria-hidden />}>
        {status === 'locked' ? 'Locked' : 'Closed'}
      </Badge>
    );
  return <StatusBadge status={status} label={status === 'open' ? 'Open' : 'Draft'} />;
}

export function RatingValue({ value, scale, className }: { value?: number | null; scale?: RatingScale; className?: string }) {
  if (value === null || value === undefined) return <span className="text-ink-muted">—</span>;
  const label = scale ? scale.labels[Math.min(scale.max, Math.max(scale.min, Math.round(value))) - scale.min] : undefined;
  return (
    <span className={cn('inline-flex items-center gap-1', className)}>
      <Star className="h-3.5 w-3.5 fill-amber-400 text-amber-400" aria-hidden />
      <span className="font-semibold text-ink">{value.toFixed(1)}</span>
      {label && <span className="text-xs text-ink-muted">· {label}</span>}
    </span>
  );
}

/** Keyboard-accessible rating radio group. */
export function RatingPicker({ value, onChange, scale, disabled, label }: { value?: number; onChange: (v: number) => void; scale: RatingScale; disabled?: boolean; label: string }) {
  const points = Array.from({ length: scale.max - scale.min + 1 }, (_, i) => scale.min + i);
  return (
    <div role="radiogroup" aria-label={label} className="flex flex-wrap gap-1.5">
      {points.map((p, i) => (
        <button
          key={p}
          type="button"
          role="radio"
          aria-checked={value === p}
          disabled={disabled}
          title={scale.labels[i]}
          onClick={() => onChange(p)}
          className={cn(
            'flex h-8 min-w-8 items-center justify-center rounded-lg border px-2 text-sm font-medium transition disabled:cursor-not-allowed disabled:opacity-60',
            value === p ? 'border-brand-600 bg-brand-600 text-white' : 'border-slate-300 bg-white text-ink hover:border-brand-400',
          )}
        >
          {p}
        </button>
      ))}
      {value !== undefined && <span className="self-center text-xs text-ink-muted">{scale.labels[value - scale.min]}</span>}
    </div>
  );
}

export function AnonymityIndicator({ anonymous }: { anonymous: boolean }) {
  return anonymous ? (
    <Badge tone="purple" icon={<EyeOff className="h-3 w-3" aria-hidden />}>
      Anonymous — consolidated themes only
    </Badge>
  ) : (
    <Badge tone="gray">Named feedback</Badge>
  );
}

const TRAIN_LABEL: Record<TrainingRecord['status'], string> = {
  assigned: 'Assigned',
  overdue: 'Overdue',
  valid: 'Valid',
  expiring: 'Expiring',
  expired: 'Expired',
};

export function TrainingStatus({ r }: { r: TrainingRecord }) {
  const label = r.status === 'expiring' && r.alert_band ? `Expiring · ${r.alert_band}-day` : TRAIN_LABEL[r.status];
  return (
    <div className="flex flex-col items-start gap-1">
      <StatusBadge status={r.status === 'expired' ? 'overdue' : r.status === 'assigned' ? 'pending' : r.status} label={label} />
      {r.blocks_rostering && (
        <span className="inline-flex items-center gap-1 text-[11px] font-medium text-red-700">
          <ShieldAlert className="h-3 w-3" aria-hidden />
          Blocks clinical rostering
        </span>
      )}
    </div>
  );
}

export const TRAINING_TYPE_LABEL: Record<string, string> = {
  clinical_mandatory: 'Mandatory clinical',
  mandatory: 'Mandatory',
  professional: 'Professional',
  soft_skill: 'Soft skill',
};

export function WeightTotal({ total }: { total: number }) {
  const ok = total === 100;
  return (
    <span
      role="status"
      aria-live="polite"
      className={cn('inline-flex items-center rounded-full px-2.5 py-1 text-xs font-semibold', ok ? 'bg-emerald-50 text-emerald-700' : 'bg-red-50 text-red-700')}
    >
      Total weight {total}% {ok ? '✓' : '— must be 100% (WEIGHTS_NOT_100)'}
    </span>
  );
}
