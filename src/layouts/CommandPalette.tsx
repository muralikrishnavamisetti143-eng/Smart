import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { CornerDownLeft, Search } from 'lucide-react';
import { cn } from '@/lib/utils';
import type { NavLeaf } from './navTree';

/** "Search pages" (Ctrl/Cmd+K): every menu link the user can open, filtered as they type. */
export function CommandPalette({ open, onClose, leaves }: { open: boolean; onClose: () => void; leaves: NavLeaf[] }) {
  const navigate = useNavigate();
  const [q, setQ] = useState('');
  const [sel, setSel] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);

  useEffect(() => {
    if (!open) return;
    setQ('');
    setSel(0);
    const t = window.setTimeout(() => input.current?.focus(), 0);
    return () => window.clearTimeout(t);
  }, [open]);

  const results = useMemo(() => {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length) return leaves;
    return leaves
      .map((l) => {
        const label = l.node.label.toLowerCase();
        const hay = `${label} ${l.trail.join(' ').toLowerCase()} ${l.node.path}`;
        if (!words.every((w) => hay.includes(w))) return null;
        const score = label.startsWith(words[0]!) ? 0 : label.includes(words[0]!) ? 1 : 2;
        return { l, score };
      })
      .filter((x): x is { l: NavLeaf; score: number } => !!x)
      .sort((a, b) => a.score - b.score)
      .map((x) => x.l);
  }, [q, leaves]);

  useEffect(() => setSel(0), [q]);
  useEffect(() => {
    list.current?.querySelector<HTMLElement>(`[data-idx="${sel}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [sel]);

  if (!open) return null;
  const go = (l?: NavLeaf) => {
    if (!l) return;
    onClose();
    navigate(l.node.path!);
  };

  return (
    <div className="fixed inset-0 z-[60] flex items-start justify-center px-3 pt-[12vh]" role="dialog" aria-modal="true" aria-label="Search pages">
      <div className="absolute inset-0 bg-slate-900/40 backdrop-blur-[1px]" onClick={onClose} />
      <div className="relative w-full max-w-xl overflow-hidden rounded-2xl border border-line bg-white shadow-2xl">
        <div className="flex items-center gap-3 border-b border-line px-4">
          <Search className="h-5 w-5 shrink-0 text-ink-muted" aria-hidden />
          <input
            ref={input}
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') {
                e.preventDefault();
                setSel((s) => Math.min(s + 1, results.length - 1));
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                setSel((s) => Math.max(s - 1, 0));
              } else if (e.key === 'Enter') {
                e.preventDefault();
                go(results[sel]);
              } else if (e.key === 'Escape') onClose();
            }}
            placeholder="Search pages…"
            className="h-14 min-w-0 flex-1 bg-transparent text-[15px] text-ink placeholder:text-slate-400 focus:outline-none focus-visible:ring-0 focus-visible:ring-offset-0"
            role="combobox"
            aria-expanded
            aria-controls="command-palette-list"
            aria-activedescendant={results[sel] ? `cp-${sel}` : undefined}
          />
          <kbd className="hidden rounded border border-line bg-canvas px-1.5 py-0.5 text-[11px] text-ink-muted sm:block">Esc</kbd>
        </div>
        <ul ref={list} id="command-palette-list" role="listbox" className="max-h-[50vh] overflow-y-auto p-2">
          {results.length ? (
            results.map((l, i) => (
              <li key={l.node.key} id={`cp-${i}`} data-idx={i} role="option" aria-selected={i === sel}>
                <button
                  type="button"
                  onMouseMove={() => setSel(i)}
                  onClick={() => go(l)}
                  className={cn('flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left', i === sel ? 'bg-brand-50 text-brand-800' : 'text-ink')}
                >
                  <span className={cn('rounded-md p-1.5', i === sel ? 'bg-white text-brand-600' : 'bg-canvas text-ink-muted')}>
                    <l.node.icon className="h-4 w-4" aria-hidden />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium">{l.node.label}</span>
                    {!!l.trail.length && <span className="block truncate text-xs text-ink-muted">{l.trail.join(' › ')}</span>}
                  </span>
                  {i === sel && <CornerDownLeft className="h-4 w-4 shrink-0 text-brand-600" aria-hidden />}
                </button>
              </li>
            ))
          ) : (
            <li className="px-3 py-8 text-center text-sm text-ink-muted">No pages match “{q}”.</li>
          )}
        </ul>
        <div className="hidden items-center gap-4 border-t border-line bg-canvas px-4 py-2 text-[11px] text-ink-muted sm:flex">
          <span>↑ ↓ to move</span>
          <span>Enter to open</span>
          <span>Esc to close</span>
        </div>
      </div>
    </div>
  );
}
