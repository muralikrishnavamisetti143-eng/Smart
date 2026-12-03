import type { ReactNode } from 'react';
import { AlertTriangle, CheckCircle2, Clock, Inbox, Info, Lock, RefreshCw, XCircle, type LucideIcon } from 'lucide-react';
import { cn, initials, titleCase } from '@/lib/utils';
import { Button } from './Button';

export function Card({ children, className, padded = true }: { children: ReactNode; className?: string; padded?: boolean }) {
  return <div className={cn('rounded-xl border border-slate-200 bg-white shadow-card', padded && 'p-5', className)}>{children}</div>;
}

export function CardHeader({ title, subtitle, actions, className }: { title: ReactNode; subtitle?: ReactNode; actions?: ReactNode; className?: string }) {
  return (
    <div className={cn('mb-4 flex flex-wrap items-start justify-between gap-3', className)}>
      <div>
        <h3 className="text-sm font-semibold text-ink">{title}</h3>
        {subtitle && <p className="mt-0.5 text-xs text-ink-muted">{subtitle}</p>}
      </div>
      {actions && <div className="flex items-center gap-2">{actions}</div>}
    </div>
  );
}

export function PageHeader({
  title,
  subtitle,
  actions,
  breadcrumbs,
}: {
  title: ReactNode;
  subtitle?: ReactNode;
  actions?: ReactNode;
  breadcrumbs?: ReactNode;
}) {
  return (
    <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
      <div className="min-w-0">
        {breadcrumbs && <div className="mb-1 text-xs text-ink-muted">{breadcrumbs}</div>}
        <h1 className="truncate text-xl font-semibold text-ink">{title}</h1>
        {subtitle && <p className="mt-1 text-sm text-ink-muted">{subtitle}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

export type Tone = 'gray' | 'blue' | 'green' | 'amber' | 'red' | 'purple' | 'teal';

const tones: Record<Tone, string> = {
  gray: 'bg-slate-100 text-slate-700 ring-slate-200',
  blue: 'bg-blue-50 text-blue-700 ring-blue-200',
  green: 'bg-emerald-50 text-emerald-700 ring-emerald-200',
  amber: 'bg-amber-50 text-amber-800 ring-amber-200',
  red: 'bg-red-50 text-red-700 ring-red-200',
  purple: 'bg-violet-50 text-violet-700 ring-violet-200',
  teal: 'bg-teal-50 text-teal-700 ring-teal-200',
};

export function Badge({ children, tone = 'gray', icon, className }: { children: ReactNode; tone?: Tone; icon?: ReactNode; className?: string }) {
  return (
    <span className={cn('inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium ring-1 ring-inset', tones[tone], className)}>
      {icon}
      {children}
    </span>
  );
}

/**
 * Status chip that never relies on colour alone (WCAG): colour + icon + text.
 * Unknown statuses fall back to gray.
 */
const STATUS_TONES: Record<string, Tone> = {
  active: 'green', approved: 'green', verified: 'green', confirmed: 'green', completed: 'green', present: 'green', paid: 'green', published: 'green', accepted: 'green', hired: 'green', compliant: 'green', ok: 'green', online: 'green', signed: 'green', locked: 'purple', disbursed: 'green', resolved: 'green', closed: 'gray', valid: 'green', ingested: 'green', acknowledged: 'green', filled: 'green',
  pending: 'amber', submitted: 'amber', pending_verification: 'amber', probation: 'blue', draft: 'gray', in_review: 'amber', under_review: 'amber', review: 'amber', expiring: 'amber', late: 'amber', flagged: 'amber', warning: 'amber', scheduled: 'blue', notice: 'amber', on_notice: 'amber', in_progress: 'blue', open: 'blue', computing: 'blue', computed: 'blue', sent: 'blue', viewed: 'blue', interview: 'blue', screened: 'blue', selected: 'teal', offer: 'teal', applied: 'gray', half_day: 'amber', early_out: 'amber', in_grace: 'amber', on_leave: 'purple', holiday: 'purple', weekly_off: 'gray', degraded: 'amber', duplicate: 'gray', reupload_required: 'amber', pre_boarding: 'gray', pre_joining: 'gray', not_yet_in: 'gray', checked_out: 'gray', on_break: 'blue',
  rejected: 'red', expired: 'red', suspended: 'red', absent: 'red', cancelled: 'gray', failed: 'red', declined: 'red', withdrawn: 'gray', restricted: 'red', blocked: 'red', non_compliant: 'red', below_min: 'red', offline: 'red', overdue: 'red', separated: 'gray', exited: 'gray', revoked: 'red', quarantined: 'red', terminated: 'red', superseded: 'gray',
};

function iconFor(tone: Tone): LucideIcon {
  if (tone === 'green') return CheckCircle2;
  if (tone === 'red') return XCircle;
  if (tone === 'amber') return AlertTriangle;
  if (tone === 'blue' || tone === 'teal') return Clock;
  return Info;
}

export function StatusBadge({ status, label, tone }: { status?: string | null; label?: string; tone?: Tone }) {
  if (!status) return <span className="text-ink-muted">—</span>;
  const key = status.toLowerCase().replace(/[\s-]+/g, '_');
  const t = tone ?? STATUS_TONES[key] ?? 'gray';
  const Icon = iconFor(t);
  return (
    <Badge tone={t} icon={<Icon className="h-3 w-3" aria-hidden />}>
      {label ?? titleCase(status)}
    </Badge>
  );
}

export function Avatar({ name, src, size = 'md' }: { name?: string; src?: string | null; size?: 'sm' | 'md' | 'lg' | 'xl' }) {
  const s = { sm: 'h-7 w-7 text-[10px]', md: 'h-9 w-9 text-xs', lg: 'h-12 w-12 text-sm', xl: 'h-16 w-16 text-lg' }[size];
  if (src) return <img src={src} alt={name ?? ''} className={cn('rounded-full object-cover', s)} />;
  const palette = ['bg-brand-100 text-brand-700', 'bg-emerald-100 text-emerald-700', 'bg-amber-100 text-amber-800', 'bg-violet-100 text-violet-700', 'bg-rose-100 text-rose-700', 'bg-teal-100 text-teal-700'];
  const idx = (name ?? '').split('').reduce((a, c) => a + c.charCodeAt(0), 0) % palette.length;
  return (
    <span className={cn('inline-flex shrink-0 items-center justify-center rounded-full font-semibold', palette[idx], s)} aria-hidden>
      {initials(name)}
    </span>
  );
}

export function Spinner({ className }: { className?: string }) {
  return <span className={cn('inline-block h-5 w-5 animate-spin rounded-full border-2 border-slate-300 border-t-brand-600', className)} role="status" aria-label="Loading" />;
}

export function Skeleton({ className }: { className?: string }) {
  return <div className={cn('animate-pulse rounded-md bg-slate-200/70', className)} />;
}

export function EmptyState({ title, description, action, icon: Icon = Inbox }: { title: string; description?: ReactNode; action?: ReactNode; icon?: LucideIcon }) {
  return (
    <div className="flex flex-col items-center justify-center px-6 py-12 text-center">
      <div className="mb-3 rounded-full bg-slate-100 p-3">
        <Icon className="h-6 w-6 text-slate-400" aria-hidden />
      </div>
      <p className="text-sm font-medium text-ink">{title}</p>
      {description && <p className="mt-1 max-w-sm text-sm text-ink-muted">{description}</p>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

export function ErrorState({ message, onRetry }: { message?: string; onRetry?: () => void }) {
  return (
    <div className="flex flex-col items-center justify-center px-6 py-12 text-center">
      <div className="mb-3 rounded-full bg-red-50 p-3">
        <AlertTriangle className="h-6 w-6 text-red-500" aria-hidden />
      </div>
      <p className="text-sm font-medium text-ink">Couldn't load this</p>
      <p className="mt-1 max-w-sm text-sm text-ink-muted">{message ?? 'Something went wrong.'}</p>
      {onRetry && (
        <Button variant="outline" size="sm" className="mt-4" icon={<RefreshCw className="h-3.5 w-3.5" />} onClick={onRetry}>
          Retry
        </Button>
      )}
    </div>
  );
}

export function Alert({ tone = 'blue', title, children, className }: { tone?: 'blue' | 'amber' | 'red' | 'green'; title?: ReactNode; children?: ReactNode; className?: string }) {
  const map = {
    blue: ['border-blue-200 bg-blue-50 text-blue-900', Info],
    amber: ['border-amber-200 bg-amber-50 text-amber-900', AlertTriangle],
    red: ['border-red-200 bg-red-50 text-red-900', XCircle],
    green: ['border-emerald-200 bg-emerald-50 text-emerald-900', CheckCircle2],
  } as const;
  const [cls, Icon] = map[tone];
  return (
    <div className={cn('flex gap-3 rounded-lg border p-3 text-sm', cls, className)} role={tone === 'red' ? 'alert' : 'status'}>
      <Icon className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
      <div className="min-w-0">
        {title && <p className="font-medium">{title}</p>}
        {children && <div className={cn(title && 'mt-0.5', 'opacity-90')}>{children}</div>}
      </div>
    </div>
  );
}

/** Sensitive value the viewer cannot see in full. */
export function Masked({ value }: { value?: string | null }) {
  return (
    <span className="inline-flex items-center gap-1 font-mono text-ink-soft" title="Restricted — masked for your role">
      <Lock className="h-3 w-3 text-ink-muted" aria-hidden />
      {value || '••••'}
      <span className="sr-only">(masked)</span>
    </span>
  );
}

export function StatCard({
  label,
  value,
  hint,
  icon: Icon,
  tone = 'blue',
  onClick,
}: {
  label: string;
  value: ReactNode;
  hint?: ReactNode;
  icon?: LucideIcon;
  tone?: 'blue' | 'green' | 'amber' | 'red' | 'purple' | 'gray';
  onClick?: () => void;
}) {
  const iconTone = {
    blue: 'bg-brand-50 text-brand-600',
    green: 'bg-emerald-50 text-emerald-600',
    amber: 'bg-amber-50 text-amber-600',
    red: 'bg-red-50 text-red-600',
    purple: 'bg-violet-50 text-violet-600',
    gray: 'bg-slate-100 text-slate-600',
  }[tone];
  const Comp = onClick ? 'button' : 'div';
  return (
    <Comp onClick={onClick} className={cn('flex w-full items-start gap-4 rounded-xl border border-slate-200 bg-white p-4 text-left shadow-card', onClick && 'transition hover:border-brand-300 hover:shadow')}>
      {Icon && (
        <span className={cn('rounded-lg p-2.5', iconTone)}>
          <Icon className="h-5 w-5" aria-hidden />
        </span>
      )}
      <div className="min-w-0">
        <p className="text-xs font-medium text-ink-muted">{label}</p>
        <p className="mt-1 text-2xl font-semibold text-ink">{value}</p>
        {hint && <p className="mt-0.5 text-xs text-ink-muted">{hint}</p>}
      </div>
    </Comp>
  );
}

export function DescriptionList({ items, cols = 2 }: { items: { label: ReactNode; value: ReactNode; hidden?: boolean }[]; cols?: 1 | 2 | 3 }) {
  const c = { 1: '', 2: 'sm:grid-cols-2', 3: 'sm:grid-cols-2 lg:grid-cols-3' }[cols];
  return (
    <dl className={cn('grid grid-cols-1 gap-x-6 gap-y-4', c)}>
      {items
        .filter((i) => !i.hidden)
        .map((i, idx) => (
          <div key={idx} className="min-w-0">
            <dt className="text-xs font-medium text-ink-muted">{i.label}</dt>
            <dd className="mt-0.5 break-words text-sm text-ink">{i.value ?? '—'}</dd>
          </div>
        ))}
    </dl>
  );
}

export function Timeline({ items }: { items: { id: string; title: ReactNode; meta?: ReactNode; body?: ReactNode; tone?: Tone }[] }) {
  if (!items.length) return <EmptyState title="No history yet" />;
  return (
    <ol className="relative space-y-5 border-l border-slate-200 pl-5">
      {items.map((i) => (
        <li key={i.id} className="relative">
          <span className={cn('absolute -left-[26px] top-1 h-3 w-3 rounded-full ring-4 ring-white', i.tone === 'red' ? 'bg-red-500' : i.tone === 'green' ? 'bg-emerald-500' : i.tone === 'amber' ? 'bg-amber-500' : 'bg-brand-500')} />
          <p className="text-sm font-medium text-ink">{i.title}</p>
          {i.meta && <p className="text-xs text-ink-muted">{i.meta}</p>}
          {i.body && <div className="mt-1 text-sm text-ink-soft">{i.body}</div>}
        </li>
      ))}
    </ol>
  );
}

export function ProgressBar({ value, max = 100, tone = 'blue', label }: { value: number; max?: number; tone?: 'blue' | 'green' | 'amber' | 'red'; label?: string }) {
  const pct = Math.max(0, Math.min(100, (value / (max || 1)) * 100));
  const c = { blue: 'bg-brand-600', green: 'bg-emerald-500', amber: 'bg-amber-500', red: 'bg-red-500' }[tone];
  return (
    <div className="w-full" role="progressbar" aria-valuenow={value} aria-valuemin={0} aria-valuemax={max} aria-label={label}>
      <div className="h-2 w-full overflow-hidden rounded-full bg-slate-100">
        <div className={cn('h-full rounded-full transition-all', c)} style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}
