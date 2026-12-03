import { useMemo, useState } from 'react';
import { Checkbox } from '@/components/ui';
import { cn } from '@/lib/utils';

type Flat = Record<string, string>;

function flatten(v: unknown, prefix = '', out: Flat = {}): Flat {
  if (v === null || v === undefined) {
    if (prefix) out[prefix] = v === null ? 'null' : '';
    return out;
  }
  if (Array.isArray(v)) {
    if (!v.length) out[prefix] = '[]';
    else if (v.every((x) => typeof x !== 'object' || x === null)) out[prefix] = v.join(', ');
    else v.forEach((x, i) => flatten(x, `${prefix}[${i}]`, out));
    return out;
  }
  if (typeof v === 'object') {
    const entries = Object.entries(v as Record<string, unknown>);
    if (!entries.length && prefix) out[prefix] = '{}';
    entries.forEach(([k, x]) => flatten(x, prefix ? `${prefix}.${k}` : k, out));
    return out;
  }
  out[prefix || 'value'] = String(v);
  return out;
}

/** Field-level before/after comparison for audit entries. */
export function JsonDiff({ before, after }: { before: unknown; after: unknown }) {
  const [showAll, setShowAll] = useState(false);
  const rows = useMemo(() => {
    const a = flatten(before);
    const b = flatten(after);
    const keys = Array.from(new Set([...Object.keys(a), ...Object.keys(b)])).sort();
    return keys.map((k) => ({ key: k, before: a[k], after: b[k], changed: a[k] !== b[k] }));
  }, [before, after]);
  const changed = rows.filter((r) => r.changed);
  const shown = showAll ? rows : changed;
  if (!rows.length) return <p className="text-sm text-ink-muted">No field data recorded for this action.</p>;
  return (
    <div>
      <div className="mb-2 flex items-center justify-between">
        <p className="text-xs text-ink-muted">
          {changed.length} field(s) changed{before == null ? ' · created' : after == null ? ' · removed' : ''}
        </p>
        <Checkbox checked={showAll} onChange={(e) => setShowAll(e.target.checked)} label="Show unchanged" />
      </div>
      <div className="overflow-hidden rounded-lg border border-slate-200">
        <table className="min-w-full table-fixed text-xs">
          <thead className="bg-slate-50 text-left uppercase tracking-wide text-ink-muted">
            <tr>
              <th className="w-1/3 px-3 py-2 font-semibold">Field</th>
              <th className="w-1/3 px-3 py-2 font-semibold">Before</th>
              <th className="w-1/3 px-3 py-2 font-semibold">After</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {shown.map((r) => (
              <tr key={r.key}>
                <td className="break-all px-3 py-1.5 font-mono text-ink-soft">{r.key}</td>
                <td className={cn('break-words px-3 py-1.5', r.changed && r.before !== undefined && 'bg-red-50 text-red-800 line-through decoration-red-300')}>{r.before ?? <span className="text-ink-muted">—</span>}</td>
                <td className={cn('break-words px-3 py-1.5', r.changed && r.after !== undefined && 'bg-emerald-50 text-emerald-800')}>{r.after ?? <span className="text-ink-muted">—</span>}</td>
              </tr>
            ))}
            {!shown.length && (
              <tr>
                <td colSpan={3} className="px-3 py-3 text-center text-ink-muted">
                  No differences.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
