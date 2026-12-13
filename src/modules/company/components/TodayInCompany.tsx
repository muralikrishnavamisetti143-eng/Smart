import { useState } from 'react';
import { Award, Cake, CalendarX2, UserPlus, type LucideIcon } from 'lucide-react';
import { Avatar, Modal } from '@/components/ui';
import { cn, formatDate } from '@/lib/utils';
import { useOverview, type PersonRow } from '../api';

interface CardInfo {
  label: string;
  icon: LucideIcon;
  tone: string;
  count: number;
  people?: PersonRow[];
  note?: (p: PersonRow) => string;
}

/** On leave, birthdays, anniversaries and new joiners: counters everyone in the company sees. */
export function TodayInCompany({ className }: { className?: string }) {
  const { data: d } = useOverview();
  const [open, setOpen] = useState<CardInfo | null>(null);
  if (!d) return null;
  const cards: CardInfo[] = [
    ...(d.on_leave_count === undefined ? [] : [{ label: 'On Leave Today', icon: CalendarX2, tone: 'bg-rose-50 text-rose-700', count: d.on_leave_count, people: d.on_leave }]),
    { label: 'Birthdays Today', icon: Cake, tone: 'bg-amber-50 text-amber-700', count: d.birthdays.length, people: d.birthdays },
    { label: 'Work Anniversaries', icon: Award, tone: 'bg-violet-50 text-violet-700', count: d.anniversaries.length, people: d.anniversaries, note: (p) => `${p.years} ${p.years === 1 ? 'year' : 'years'}` },
    { label: 'New Joinees This Month', icon: UserPlus, tone: 'bg-emerald-50 text-emerald-700', count: d.new_joiners.length, people: d.new_joiners, note: (p) => `Joined ${formatDate(p.joined_on)}` },
  ];
  return (
    <>
      <div className={cn('grid gap-4 sm:grid-cols-2 xl:grid-cols-4', className)}>
        {cards.map((c) => {
          const clickable = !!c.people?.length;
          const Comp = clickable ? 'button' : 'div';
          return (
            <Comp key={c.label} onClick={clickable ? () => setOpen(c) : undefined} className={cn('flex items-center justify-between rounded-xl border border-slate-200 bg-white p-4 text-left shadow-card', clickable && 'hover:border-brand-300')}>
              <span>
                <span className="block text-xs font-medium text-ink-muted">{c.label}</span>
                <span className="mt-1 block text-2xl font-semibold">{c.count}</span>
              </span>
              <span className={cn('rounded-xl p-3', c.tone)}>
                <c.icon className="h-5 w-5" aria-hidden />
              </span>
            </Comp>
          );
        })}
      </div>
      <Modal open={!!open} onClose={() => setOpen(null)} title={open?.label} size="sm">
        <ul className="divide-y divide-slate-100">
          {open?.people?.map((p) => (
            <li key={p.id} className="flex items-center gap-3 py-2.5">
              <Avatar name={p.name} size="sm" />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-medium">{p.name}</span>
                <span className="block truncate text-xs text-ink-muted">{p.department}</span>
              </span>
              {open.note && <span className="text-xs text-ink-muted">{open.note(p)}</span>}
            </li>
          ))}
        </ul>
      </Modal>
    </>
  );
}
