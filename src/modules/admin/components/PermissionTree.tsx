import { useEffect, useMemo, useRef, useState, type InputHTMLAttributes } from 'react';
import { ChevronDown, ChevronRight, Lock } from 'lucide-react';
import { cn } from '@/lib/utils';
import { grantorHolds } from '../lib/permissions';
import { nodeState, pagesOf, type PermNode } from '../lib/permissionTree';

/** Checkbox with an indeterminate (partly selected) state. */
export function TriCheckbox({ state, ...rest }: { state: 'all' | 'some' | 'none' } & Omit<InputHTMLAttributes<HTMLInputElement>, 'checked' | 'type'>) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = state === 'some';
  }, [state]);
  return (
    <input
      ref={ref}
      type="checkbox"
      checked={state === 'all'}
      aria-checked={state === 'some' ? 'mixed' : state === 'all'}
      className="h-4 w-4 shrink-0 rounded border-slate-300 text-brand-600 focus:ring-brand-500 disabled:cursor-not-allowed disabled:opacity-50"
      {...rest}
    />
  );
}

interface Props {
  sections: PermNode[];
  selected: Set<string>;
  onChange: (next: Set<string>) => void;
  /** Codes the editing admin may grant. */
  grantor: Set<string>;
  /** Human labels for codes (shown when a page's codes are expanded). */
  labels: Map<string, string>;
  readOnly?: boolean;
  /** Every box shown ticked (Super Admin "*"). */
  allOn?: boolean;
  filter?: string;
}

/** "Permissions (Hierarchical)": menu section → group → page, in three columns. */
export function PermissionTree({ sections, selected, onChange, grantor, labels, readOnly, allOn, filter }: Props) {
  const [open, setOpen] = useState<Set<string>>(new Set());
  const q = (filter ?? '').trim().toLowerCase();

  const visible = useMemo(() => {
    if (!q) return sections;
    const prune = (n: PermNode): PermNode | null => {
      if (n.label.toLowerCase().includes(q) || n.codes.some((c) => c.includes(q))) return n;
      if (!n.children) return null;
      const children = n.children.map(prune).filter((c): c is PermNode => !!c);
      return children.length ? { ...n, children } : null;
    };
    return sections.map(prune).filter((s): s is PermNode => !!s);
  }, [sections, q]);

  const set = (codes: string[], on: boolean) => {
    const next = new Set(selected);
    codes.forEach((c) => {
      if (on && grantorHolds(grantor, c)) next.add(c);
      if (!on) next.delete(c);
    });
    onChange(next);
  };
  const stateOf = (n: PermNode) => (allOn && n.codes.length ? 'all' : nodeState(n, selected));
  const blocked = (n: PermNode) => n.codes.filter((c) => !grantorHolds(grantor, c) && !selected.has(c));
  const toggleOpen = (k: string) => setOpen((s) => (s.has(k) ? new Set([...s].filter((x) => x !== k)) : new Set([...s, k])));

  const row = (n: PermNode, depth: number) => {
    const st = stateOf(n);
    const locked = blocked(n);
    const disabled = readOnly || allOn || !n.codes.length || locked.length === n.codes.length;
    const expandable = !n.children && n.codes.length > 1;
    const isOpen = open.has(n.key) || (!!q && expandable);
    return (
      <li key={n.key}>
        <div className={cn('flex items-start gap-2 py-1', depth === 1 && 'font-medium text-ink', depth > 1 && 'text-ink-soft')} style={{ paddingLeft: `${(depth - 1) * 1.1}rem` }}>
          <TriCheckbox
            state={st}
            disabled={disabled}
            onChange={(e) => set(n.codes, e.target.checked)}
            aria-label={n.label}
            title={n.automatic ? 'Shown automatically — nothing to grant on its own' : n.codes.join(', ')}
            className="mt-0.5 h-4 w-4 shrink-0 rounded border-slate-300 text-brand-600 focus:ring-brand-500 disabled:cursor-not-allowed disabled:opacity-50"
          />
          <span className={cn('min-w-0 flex-1 text-[13px] leading-5', n.automatic && 'text-ink-muted')}>
            {n.label}
            {n.automatic && <span className="ml-1 text-[11px] italic">(automatic)</span>}
            {locked.length > 0 && <Lock className="ml-1 inline h-3 w-3 text-ink-muted" aria-label="Includes permissions you do not hold" />}
          </span>
          {expandable && (
            <button type="button" className="rounded p-0.5 text-ink-muted hover:bg-slate-100" onClick={() => toggleOpen(n.key)} aria-label={isOpen ? 'Hide permissions' : 'Show permissions'} aria-expanded={isOpen}>
              {isOpen ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
            </button>
          )}
        </div>
        {n.children && <ul>{n.children.map((c) => row(c, depth + 1))}</ul>}
        {expandable && isOpen && (
          <ul className="mb-1 border-l border-slate-200" style={{ marginLeft: `${(depth - 1) * 1.1 + 0.45}rem` }}>
            {n.codes.map((c) => {
              const on = allOn || selected.has(c);
              const held = grantorHolds(grantor, c);
              return (
                <li key={c} className="flex items-start gap-2 py-0.5 pl-3 text-xs text-ink-muted">
                  <input
                    type="checkbox"
                    className="mt-0.5 h-3.5 w-3.5 rounded border-slate-300 text-brand-600 disabled:opacity-50"
                    checked={on}
                    disabled={readOnly || allOn || (!held && !on)}
                    onChange={(e) => set([c], e.target.checked)}
                    aria-label={c}
                  />
                  <span title={c}>
                    {labels.get(c) ?? c}
                    <span className="ml-1 font-mono text-[10px] text-slate-400">{c}</span>
                  </span>
                </li>
              );
            })}
          </ul>
        )}
      </li>
    );
  };

  if (!visible.length) return <p className="py-6 text-center text-sm text-ink-muted">No menu items match.</p>;
  return (
    <div className="gap-4 md:columns-2 xl:columns-3">
      {visible.map((s) => {
        const pages = pagesOf(s).filter((p) => p.codes.length);
        const on = pages.filter((p) => stateOf(p) === 'all').length;
        return (
          <section key={s.key} className="mb-4 break-inside-avoid rounded-lg border border-slate-200 bg-white p-3">
            <div className="mb-1 flex items-center gap-2 border-b border-slate-100 pb-2">
              <TriCheckbox state={stateOf(s)} disabled={readOnly || allOn || !s.codes.length} onChange={(e) => set(s.codes, e.target.checked)} aria-label={s.label} />
              <h3 className="flex-1 text-sm font-semibold text-ink">{s.label}</h3>
              <span className="text-[11px] tabular-nums text-ink-muted">
                {on}/{pages.length}
              </span>
            </div>
            <ul>{(s.children ?? []).map((c) => row(c, 1))}</ul>
          </section>
        );
      })}
    </div>
  );
}
