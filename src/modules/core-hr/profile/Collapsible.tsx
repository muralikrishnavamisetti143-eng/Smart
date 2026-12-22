import { useCallback, useState, type ReactNode } from 'react';
import { ChevronDown } from 'lucide-react';
import { cn } from '@/lib/utils';

/** Open/closed state for a set of named sections; lives as long as the page is mounted. */
export function useSectionState(keys: string[], initiallyOpen: string[] = []) {
  const [open, setOpen] = useState<Record<string, boolean>>(() => Object.fromEntries(keys.map((k) => [k, initiallyOpen.includes(k)])));
  const toggle = useCallback((k: string) => setOpen((o) => ({ ...o, [k]: !o[k] })), []);
  const setAll = useCallback((v: boolean) => setOpen(() => Object.fromEntries(keys.map((k) => [k, v]))), [keys]);
  return { open, toggle, expandAll: () => setAll(true), collapseAll: () => setAll(false) };
}

export function CollapsibleSection({
  id,
  title,
  subtitle,
  open,
  onToggle,
  actions,
  children,
}: {
  id: string;
  title: ReactNode;
  subtitle?: ReactNode;
  open: boolean;
  onToggle: () => void;
  actions?: ReactNode;
  children: ReactNode;
}) {
  const bodyId = `section-${id}`;
  return (
    <section className="min-w-0 rounded-xl border border-slate-200 bg-white shadow-card">
      <div className="flex items-center gap-2 pr-3">
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={open}
          aria-controls={bodyId}
          className="flex min-w-0 flex-1 items-center gap-3 rounded-xl px-4 py-3 text-left hover:bg-slate-50 sm:px-5"
        >
          <ChevronDown className={cn('h-4 w-4 shrink-0 text-ink-muted transition-transform', !open && '-rotate-90')} aria-hidden />
          <span className="min-w-0">
            <span className="block truncate text-sm font-semibold text-ink">{title}</span>
            {subtitle && <span className="block truncate text-xs text-ink-muted">{subtitle}</span>}
          </span>
        </button>
        {actions && open && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
      </div>
      {open && (
        <div id={bodyId} className="min-w-0 border-t border-slate-100 p-4 sm:p-5">
          {children}
        </div>
      )}
    </section>
  );
}
