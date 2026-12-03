import { NavLink } from 'react-router-dom';
import { AlertTriangle, Briefcase, CheckCircle2, Clock, Clock3, Moon, PhoneCall, Split, Sun, Sunset, XCircle, type LucideIcon } from 'lucide-react';
import { cn } from '@/lib/utils';
import { usePermissions } from '@/auth/store';
import type { CoverageCell, Shift, ShiftType } from '../types';

/** Colour + icon per shift type (colour is always paired with an icon and the shift code). */
export const SHIFT_STYLE: Record<ShiftType, { cls: string; dot: string; icon: LucideIcon; label: string }> = {
  morning: { cls: 'bg-sky-50 text-sky-800 ring-sky-200', dot: 'bg-sky-500', icon: Sun, label: 'Morning' },
  evening: { cls: 'bg-amber-50 text-amber-800 ring-amber-200', dot: 'bg-amber-500', icon: Sunset, label: 'Evening' },
  night: { cls: 'bg-indigo-50 text-indigo-800 ring-indigo-200', dot: 'bg-indigo-500', icon: Moon, label: 'Night' },
  general: { cls: 'bg-emerald-50 text-emerald-800 ring-emerald-200', dot: 'bg-emerald-500', icon: Briefcase, label: 'General' },
  split: { cls: 'bg-teal-50 text-teal-800 ring-teal-200', dot: 'bg-teal-500', icon: Split, label: 'Split' },
  '12h': { cls: 'bg-rose-50 text-rose-800 ring-rose-200', dot: 'bg-rose-500', icon: Clock3, label: '12-hour' },
  on_call: { cls: 'bg-violet-50 text-violet-800 ring-violet-200', dot: 'bg-violet-500', icon: PhoneCall, label: 'On-call' },
  half_day: { cls: 'bg-slate-100 text-slate-700 ring-slate-200', dot: 'bg-slate-400', icon: Clock, label: 'Half-day' },
};

export const shiftTime = (s?: Pick<Shift, 'start' | 'end' | 'second_start' | 'second_end'> | null) =>
  s ? (s.second_start && s.second_end ? `${s.start}–${s.end} + ${s.second_start}–${s.second_end}` : `${s.start}–${s.end}`) : '';

export function ShiftChip({ shift, code, compact, className }: { shift?: Pick<Shift, 'type' | 'code' | 'name' | 'start' | 'end' | 'second_start' | 'second_end'> | null; code?: string; compact?: boolean; className?: string }) {
  const st = SHIFT_STYLE[shift?.type ?? 'general'];
  const Icon = st.icon;
  return (
    <span
      className={cn('inline-flex items-center gap-1 whitespace-nowrap rounded-md px-1.5 py-0.5 text-xs font-semibold ring-1 ring-inset', st.cls, className)}
      title={shift ? `${shift.name} · ${shiftTime(shift)}` : code}
    >
      <Icon className="h-3 w-3 shrink-0" aria-hidden />
      {shift?.code ?? code}
      {!compact && shift && <span className="font-normal opacity-80">{shiftTime(shift)}</span>}
    </span>
  );
}

const COV: Record<Exclude<CoverageCell['state'], 'none'>, { cls: string; icon: LucideIcon; label: string }> = {
  ok: { cls: 'bg-emerald-50 text-emerald-800 ring-emerald-200', icon: CheckCircle2, label: 'OK' },
  warning: { cls: 'bg-amber-50 text-amber-800 ring-amber-200', icon: AlertTriangle, label: 'Warning' },
  below_min: { cls: 'bg-red-50 text-red-700 ring-red-200', icon: XCircle, label: 'Below min' },
};

/** Coverage state: colour + icon + label + assigned/required. Shifts without a rule render nothing. */
export function CoverageBadge({ cell, showLabel = true }: { cell?: CoverageCell; showLabel?: boolean }) {
  if (!cell || cell.state === 'none') return <span className="text-xs text-ink-muted">—</span>;
  const c = COV[cell.state];
  const Icon = c.icon;
  return (
    <span className={cn('inline-flex items-center gap-1 whitespace-nowrap rounded-md px-1.5 py-0.5 text-[11px] font-medium ring-1 ring-inset', c.cls)} title={cell.message}>
      <Icon className="h-3 w-3" aria-hidden />
      {cell.assigned}/{cell.required}
      {showLabel && <span className="hidden xl:inline">· {c.label}</span>}
      <span className="sr-only">{cell.message}</span>
    </span>
  );
}

/** In-module navigation across roster operations pages. */
export function RosterTabs() {
  const { can } = usePermissions();
  const tabs = [
    { to: '/roster', label: 'Rosters', end: true, show: can('roster.view') },
    { to: '/roster/swaps', label: 'Swap requests', show: can(['roster.swap.approve', 'roster.view']) },
    { to: '/roster/open-shifts', label: 'Open shifts', show: can(['roster.openshift.manage', 'roster.view']) },
    { to: '/roster/on-call', label: 'On-call', show: can('roster.view') },
  ].filter((t) => t.show);
  return (
    <div className="mb-5 border-b border-slate-200">
      <nav className="-mb-px flex gap-1 overflow-x-auto" aria-label="Roster sections">
        {tabs.map((t) => (
          <NavLink
            key={t.to}
            to={t.to}
            end={t.end}
            className={({ isActive }) =>
              cn('whitespace-nowrap border-b-2 px-3 py-2.5 text-sm font-medium transition-colors', isActive ? 'border-brand-600 text-brand-700' : 'border-transparent text-ink-muted hover:border-slate-300 hover:text-ink')
            }
          >
            {t.label}
          </NavLink>
        ))}
      </nav>
    </div>
  );
}

export const RULE_LABELS: Record<string, string> = {
  COVERAGE_BELOW_MIN: 'Coverage below minimum',
  REST_VIOLATION: 'Rest violation',
  CONSECUTIVE_NIGHTS_EXCEEDED: 'Too many consecutive nights',
  HOUR_CAP_EXCEEDED: 'Hour cap exceeded',
  DOUBLE_BOOKED: 'Double-booked',
  BLOCKED: 'Blocked (credential / status)',
  ON_LEAVE: 'On approved leave',
  CONSECUTIVE_DAYS_EXCEEDED: 'No weekly off',
};
