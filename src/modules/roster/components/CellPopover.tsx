import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { Ban, Trash2, X } from 'lucide-react';
import { Alert, Button, Checkbox } from '@/components/ui';
import { cn, dayjs } from '@/lib/utils';
import type { Assignment, RosterStaff, Shift } from '../types';
import { SHIFT_STYLE, shiftTime } from './ShiftBits';

/**
 * Popover anchored to a roster cell: pick a shift to assign (replaces the existing one unless
 * "additional shift" is ticked) or clear the cell. Closes on Escape / outside click / scroll.
 */
export function CellPopover({
  anchor,
  staff,
  date,
  current,
  shifts,
  onLeave,
  busy,
  onAssign,
  onClear,
  onClose,
}: {
  anchor: DOMRect;
  staff: RosterStaff;
  date: string;
  current: Assignment[];
  shifts: Shift[];
  onLeave: boolean;
  busy: boolean;
  onAssign: (shiftCode: string, additional: boolean) => void;
  onClear: (a: Assignment) => void;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [additional, setAdditional] = useState(false);

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    const onScroll = (e: Event) => {
      if (ref.current && e.target instanceof Node && ref.current.contains(e.target)) return;
      onClose();
    };
    document.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', onClose);
    ref.current?.querySelector<HTMLButtonElement>('button[data-first]')?.focus();
    return () => {
      document.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', onClose);
    };
  }, [onClose]);

  const width = 300;
  const left = Math.max(8, Math.min(anchor.left, window.innerWidth - width - 8));
  const spaceBelow = window.innerHeight - anchor.bottom;
  const style: CSSProperties = spaceBelow > 360 ? { top: anchor.bottom + 4, left, width } : { bottom: window.innerHeight - anchor.top + 4, left, width };
  const scheduled = current.filter((a) => a.status === 'scheduled');

  return createPortal(
    <div ref={ref} role="dialog" aria-label={`Assign shift for ${staff.employee.name} on ${date}`} className="fixed z-50 rounded-xl border border-slate-200 bg-white p-3 shadow-xl" style={style}>
      <div className="mb-2 flex items-start justify-between gap-2">
        <div>
          <p className="text-sm font-semibold text-ink">{staff.employee.name}</p>
          <p className="text-xs text-ink-muted">{dayjs(date).format('dddd, DD MMM YYYY')}</p>
        </div>
        <button onClick={onClose} className="rounded p-1 text-ink-muted hover:bg-slate-100" aria-label="Close">
          <X className="h-4 w-4" />
        </button>
      </div>
      {staff.blocked && (
        <Alert tone="red" className="mb-2 text-xs" title="Cannot be rostered">
          {staff.blocked_reason}
        </Alert>
      )}
      {onLeave && (
        <Alert tone="amber" className="mb-2 text-xs">
          On approved leave this day — assignments will be rejected.
        </Alert>
      )}
      {scheduled.length > 0 && (
        <div className="mb-2 space-y-1">
          {scheduled.map((a) => (
            <div key={a.id} className="flex items-center justify-between rounded-lg bg-slate-50 px-2 py-1.5 text-xs">
              <span>
                Current: <strong>{a.shift_code}</strong>
                {a.override_reason && <span className="ml-1 text-amber-700">(override)</span>}
              </span>
              <Button size="sm" variant="ghost" className="h-7 text-red-600" icon={<Trash2 className="h-3.5 w-3.5" />} disabled={busy} onClick={() => onClear(a)}>
                Clear
              </Button>
            </div>
          ))}
        </div>
      )}
      <div className="grid max-h-64 grid-cols-1 gap-1 overflow-y-auto" role="list">
        {shifts.map((s, i) => {
          const st = SHIFT_STYLE[s.type];
          const Icon = st.icon;
          const isCurrent = scheduled.some((a) => a.shift_code === s.code);
          return (
            <button
              key={s.id}
              data-first={i === 0 ? '' : undefined}
              disabled={busy || (isCurrent && !additional)}
              onClick={() => onAssign(s.code, additional)}
              className={cn('flex items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left text-xs ring-1 ring-inset transition hover:brightness-95 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 disabled:opacity-50', st.cls)}
            >
              <span className="flex items-center gap-1.5 font-semibold">
                <Icon className="h-3.5 w-3.5" aria-hidden />
                {s.code} · {s.name}
              </span>
              <span className="opacity-80">{shiftTime(s)}</span>
            </button>
          );
        })}
      </div>
      {scheduled.length > 0 && (
        <Checkbox className="mt-2 text-xs" checked={additional} onChange={(e) => setAdditional(e.target.checked)} label="Add as an additional shift (keep current)" />
      )}
      {staff.blocked && (
        <p className="mt-2 flex items-center gap-1 text-[11px] text-ink-muted">
          <Ban className="h-3 w-3" /> The server re-checks credentials on every assignment.
        </p>
      )}
    </div>,
    document.body,
  );
}
