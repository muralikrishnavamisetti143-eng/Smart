import { NavLink } from 'react-router-dom';
import { usePermissions } from '@/auth/store';
import type { Tone } from '@/components/ui';
import { cn, dayjs } from '@/lib/utils';

export const TONES: Tone[] = ['gray', 'blue', 'green', 'amber', 'red', 'purple', 'teal'];
export const toneOf = (color?: string): Tone => (TONES.includes(color as Tone) ? (color as Tone) : 'gray');

/** Solid swatch classes per tone (calendar bars). Written out literally for Tailwind. */
export const SWATCH: Record<Tone, string> = {
  gray: 'bg-slate-200 text-slate-800',
  blue: 'bg-blue-200 text-blue-900',
  green: 'bg-emerald-200 text-emerald-900',
  amber: 'bg-amber-200 text-amber-900',
  red: 'bg-red-200 text-red-900',
  purple: 'bg-violet-200 text-violet-900',
  teal: 'bg-teal-200 text-teal-900',
};

export const fmtDays = (n: number) => `${Number.isInteger(n) ? n : n.toFixed(1)} day${n === 1 ? '' : 's'}`;
export const fmtNum = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(2).replace(/0$/, ''));

export function dateRange(start: string, end: string) {
  if (start === end) return dayjs(start).format('ddd, DD MMM YYYY');
  const s = dayjs(start);
  const e = dayjs(end);
  return s.year() === e.year() ? `${s.format('DD MMM')} – ${e.format('DD MMM YYYY')}` : `${s.format('DD MMM YYYY')} – ${e.format('DD MMM YYYY')}`;
}

const TABS: { to: string; label: string; perm: string | string[] }[] = [
  { to: '/leave/approvals', label: 'Approvals', perm: 'leave.approve' },
  { to: '/leave/calendar', label: 'Team calendar', perm: ['leave.calendar.view', 'leave.view'] },
  { to: '/leave/balances', label: 'Balances & ledger', perm: 'leave.view' },
  { to: '/leave/comp-off', label: 'Comp-off', perm: ['leave.manage', 'leave.view'] },
  { to: '/leave/encashment', label: 'Encashment', perm: 'leave.manage' },
  { to: '/leave/reports', label: 'Reports', perm: ['leave.view', 'reports.view'] },
  { to: '/leave/admin/policies', label: 'Types & policies', perm: 'leave.policy.manage' },
  { to: '/leave/admin/holidays', label: 'Holidays', perm: 'holiday.manage' },
];

export function firstLeaveTab(can: (p?: string | string[]) => boolean) {
  return TABS.find((t) => can(t.perm))?.to ?? '/me/leave';
}

export function LeaveTabs() {
  const { can } = usePermissions();
  return (
    <div className="mb-5 border-b border-slate-200">
      <nav className="-mb-px flex gap-1 overflow-x-auto" aria-label="Leave sections">
        {TABS.filter((t) => can(t.perm)).map((t) => (
          <NavLink
            key={t.to}
            to={t.to}
            className={({ isActive }) =>
              cn(
                'whitespace-nowrap border-b-2 px-3 py-2.5 text-sm font-medium transition-colors',
                isActive ? 'border-brand-600 text-brand-700' : 'border-transparent text-ink-muted hover:border-slate-300 hover:text-ink',
              )
            }
          >
            {t.label}
          </NavLink>
        ))}
      </nav>
    </div>
  );
}
