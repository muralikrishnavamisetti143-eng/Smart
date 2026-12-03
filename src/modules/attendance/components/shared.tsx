import { useState, type ReactNode } from 'react';
import { Building2, Globe, Lock, MapPin, MapPinOff, Smartphone, CreditCard } from 'lucide-react';
import { Avatar, Badge, Select, StatusBadge, type Option } from '@/components/ui';
import { useEmployeeOptions, employeeOptions } from '@/api/lookups';
import { cn, formatTime } from '@/lib/utils';
import { DAILY_STATUS_LABEL, LIVE_STATUS_LABEL, REASON_LABEL, SOURCE_LABEL } from '../constants';
import type { DailyStatus, EmployeeRef, LiveStatus, LocationStatus, PunchEvent, PunchSource, ShiftInfo } from '../types';

export function DailyStatusBadge({ status }: { status: DailyStatus | null | undefined }) {
  if (!status) return <StatusBadge status={null} />;
  return <StatusBadge status={status} label={DAILY_STATUS_LABEL[status]} tone={status === 'no_shift' ? 'gray' : undefined} />;
}

export function LiveStatusBadge({ status }: { status: LiveStatus }) {
  return <StatusBadge status={status === 'off_duty' ? 'closed' : status} label={LIVE_STATUS_LABEL[status]} />;
}

export function EmployeeCell({ emp, sub }: { emp?: EmployeeRef | null; sub?: ReactNode }) {
  if (!emp) return <span className="text-ink-muted">â€”</span>;
  return (
    <div className="flex min-w-0 items-center gap-2.5">
      <Avatar name={emp.name} src={emp.photo_url} size="sm" />
      <div className="min-w-0">
        <p className="truncate text-sm font-medium text-ink">{emp.name}</p>
        <p className="truncate text-xs text-ink-muted">{sub ?? [emp.employee_code, emp.designation].filter(Boolean).join(' Â· ')}</p>
      </div>
    </div>
  );
}

export function ShiftLabel({ shift }: { shift?: ShiftInfo | null }) {
  if (!shift) return <span className="text-ink-muted">No shift</span>;
  return (
    <span className="whitespace-nowrap">
      {shift.name} <span className="text-ink-muted">({shift.start}â€“{shift.end}{shift.crosses_midnight ? ' +1' : ''})</span>
    </span>
  );
}

const SOURCE_ICON: Record<PunchSource, typeof Globe> = { web: Globe, mobile: Smartphone, kiosk: Building2, card: CreditCard };

export function SourceChip({ source }: { source?: PunchSource | null }) {
  if (!source) return <span className="text-ink-muted">â€”</span>;
  const Icon = SOURCE_ICON[source];
  return (
    <span className="inline-flex items-center gap-1 text-xs text-ink-soft">
      <Icon className="h-3.5 w-3.5" aria-hidden />
      {SOURCE_LABEL[source]}
    </span>
  );
}

/** Coarse location status â€” precise coordinates are never shown here. */
export function LocationChip({ status, masked, fenceName }: { status: LocationStatus; masked?: boolean; fenceName?: string | null }) {
  if (status === 'not_required') return <Badge tone="gray">On-site device / no rule</Badge>;
  if (status === 'unknown') return <Badge tone="gray" icon={<MapPinOff className="h-3 w-3" aria-hidden />}>No location</Badge>;
  return (
    <span className="inline-flex items-center gap-1.5">
      <Badge tone={status === 'inside' ? 'green' : 'red'} icon={<MapPin className="h-3 w-3" aria-hidden />}>
        {status === 'inside' ? 'Inside fence' : 'Outside fence'}
      </Badge>
      {fenceName && <span className="text-xs text-ink-muted">{fenceName}</span>}
      {masked && (
        <span className="inline-flex items-center gap-0.5 text-[11px] text-ink-muted" title="Precise location is restricted for your role">
          <Lock className="h-3 w-3" aria-hidden /> location masked
        </span>
      )}
    </span>
  );
}

export function PunchList({ events, emptyText = 'No punches recorded.' }: { events: PunchEvent[]; emptyText?: string }) {
  if (!events.length) return <p className="py-4 text-sm text-ink-muted">{emptyText}</p>;
  return (
    <ul className="divide-y divide-slate-100">
      {events.map((e) => (
        <li key={e.id} className="flex flex-wrap items-start justify-between gap-2 py-2.5">
          <div className="min-w-0">
            <p className="text-sm font-medium text-ink">
              {e.direction === 'in' ? 'Check-in' : 'Check-out'} Â· {formatTime(e.timestamp)}
            </p>
            <div className="mt-1 flex flex-wrap items-center gap-2">
              <SourceChip source={e.source} />
              <LocationChip status={e.location_status} masked={e.location_masked} fenceName={e.fence_name} />
              {e.accuracy_m ? <span className="text-xs text-ink-muted">Â±{e.accuracy_m} m</span> : null}
              {e.device_name && <span className="text-xs text-ink-muted">{e.device_name}</span>}
            </div>
            {e.reason_code && (
              <p className="mt-1 text-xs text-ink-muted">
                <span className="font-mono">{e.reason_code}</span> â€” {REASON_LABEL[e.reason_code]}
              </p>
            )}
            {e.location && (
              <p className="mt-0.5 font-mono text-[11px] text-ink-muted">
                {e.location.lat.toFixed(5)}, {e.location.lng.toFixed(5)}
              </p>
            )}
            {e.review_reason && <p className="mt-0.5 text-xs text-ink-muted">Review note: {e.review_reason}</p>}
          </div>
          <div className="flex flex-col items-end gap-1">
            <StatusBadge status={e.validation} />
            {e.review_status && <StatusBadge status={e.review_status === 'pending' ? 'pending' : e.review_status} label={`Review: ${e.review_status}`} />}
          </div>
        </li>
      ))}
    </ul>
  );
}

/** Employee picker backed by the shared /employees/options lookup (scope-aware). */
export function EmployeeSelect({
  value,
  onChange,
  placeholder = 'Select employee',
  invalid,
  id,
  departmentId,
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  invalid?: boolean;
  id?: string;
  departmentId?: string;
}) {
  const [q, setQ] = useState('');
  const { data, isLoading } = useEmployeeOptions({ q: q || undefined, department_id: departmentId });
  const opts: Option[] = employeeOptions(data);
  return (
    <div className="space-y-1.5">
      <input
        className="block h-8 w-full rounded-md border border-slate-200 px-2 text-xs placeholder:text-slate-400 focus:border-brand-500 focus:outline-none"
        placeholder="Type to filterâ€¦"
        value={q}
        onChange={(e) => setQ(e.target.value)}
        aria-label="Filter employees"
      />
      <Select id={id} value={value} onChange={(e) => onChange(e.target.value)} options={opts} placeholder={isLoading ? 'Loadingâ€¦' : placeholder} invalid={invalid} className={cn(!value && 'text-slate-400')} />
    </div>
  );
}

export function KeyValue({ label, value }: { label: ReactNode; value: ReactNode }) {
  return (
    <div className="min-w-0">
      <p className="text-xs text-ink-muted">{label}</p>
      <p className="mt-0.5 text-sm font-medium text-ink">{value}</p>
    </div>
  );
}
