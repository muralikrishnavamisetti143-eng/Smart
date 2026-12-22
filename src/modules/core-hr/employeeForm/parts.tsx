import { useId, type ReactNode } from 'react';
import type { UseFormRegisterReturn } from 'react-hook-form';
import { Info, Plus } from 'lucide-react';
import { cn } from '@/lib/utils';

/** One card of the long form: title bar + two-column grid. */
export function Section({ id, title, subtitle, actions, children, className }: { id?: string; title: ReactNode; subtitle?: ReactNode; actions?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section id={id} className={cn('min-w-0 rounded-xl border border-slate-200 bg-white shadow-card', className)}>
      <header className="flex flex-wrap items-start justify-between gap-2 border-b border-slate-100 px-4 py-3 sm:px-5">
        <div className="min-w-0">
          <h2 className="text-sm font-semibold text-ink">{title}</h2>
          {subtitle && <p className="mt-0.5 text-xs text-ink-muted">{subtitle}</p>}
        </div>
        {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
      </header>
      <div className="p-4 sm:p-5">{children}</div>
    </section>
  );
}

/** Two-column grid used inside every section. */
export const Grid = ({ children, className }: { children: ReactNode; className?: string }) => <div className={cn('grid gap-4 md:grid-cols-2', className)}>{children}</div>;

/** Radio buttons bound to react-hook-form. */
export function RadioGroup({
  reg,
  options,
  disabled,
  invalid,
  className,
}: {
  reg: UseFormRegisterReturn;
  options: { value: string; label: ReactNode }[];
  disabled?: boolean;
  invalid?: boolean;
  className?: string;
}) {
  const id = useId();
  return (
    <div role="radiogroup" aria-invalid={invalid || undefined} className={cn('flex flex-wrap gap-x-5 gap-y-2 pt-1.5', className)}>
      {options.map((o) => (
        <label key={o.value} htmlFor={`${id}-${o.value}`} className={cn('inline-flex cursor-pointer items-center gap-2 text-sm text-ink-soft', disabled && 'cursor-not-allowed opacity-60')}>
          <input id={`${id}-${o.value}`} type="radio" value={o.value} disabled={disabled} className="h-4 w-4 border-slate-300 text-brand-600 focus:ring-brand-500" {...reg} />
          {o.label}
        </label>
      ))}
    </div>
  );
}

export const YES_NO = [
  { value: 'yes', label: 'Yes' },
  { value: 'no', label: 'No' },
];

/** Small "i" with a hover / focus tooltip. */
export function InfoTip({ text }: { text: string }) {
  return (
    <span className="group relative ml-1 inline-flex align-middle">
      <button type="button" aria-label={text} className="text-ink-muted hover:text-brand-700 focus:outline-none focus-visible:text-brand-700">
        <Info className="h-3.5 w-3.5" aria-hidden />
      </button>
      <span
        role="tooltip"
        className="pointer-events-none absolute bottom-full left-1/2 z-20 mb-1.5 hidden w-56 -translate-x-1/2 rounded-md bg-slate-800 px-2.5 py-1.5 text-[11px] font-normal leading-snug text-white shadow-lg group-focus-within:block group-hover:block"
      >
        {text}
      </span>
    </span>
  );
}

/** Field label with a trailing "+" (add inline) or link action. */
export function LabelWithAdd({ label, required, onAdd, addLabel, extra }: { label: ReactNode; required?: boolean; onAdd?: () => void; addLabel?: string; extra?: ReactNode }) {
  return (
    <span className="flex items-center justify-between gap-2">
      <span>
        {label}
        {required && <span className="ml-0.5 text-red-500">*</span>}
      </span>
      <span className="flex items-center gap-2">
        {extra}
        {onAdd && (
          <button type="button" onClick={onAdd} className="inline-flex h-5 w-5 items-center justify-center rounded border border-brand-200 text-brand-700 hover:bg-brand-50" aria-label={addLabel ?? 'Add'} title={addLabel ?? 'Add'}>
            <Plus className="h-3 w-3" aria-hidden />
          </button>
        )}
      </span>
    </span>
  );
}
