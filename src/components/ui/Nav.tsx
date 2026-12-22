import { useRef, useState, type ReactNode } from 'react';
import { Check, Search, UploadCloud, X, FileText } from 'lucide-react';
import { cn } from '@/lib/utils';
import { env } from '@/config/env';
import { Input } from './Form';

export interface TabItem {
  key: string;
  label: ReactNode;
  count?: number;
  hidden?: boolean;
}

export function Tabs({ tabs, value, onChange, className }: { tabs: TabItem[]; value: string; onChange: (k: string) => void; className?: string }) {
  return (
    <div className={cn('border-b border-slate-200', className)}>
      <nav className="relative -mb-px flex gap-1 overflow-x-auto" role="tablist">
        {tabs
          .filter((t) => !t.hidden)
          .map((t) => (
            <button
              key={t.key}
              role="tab"
              aria-selected={value === t.key}
              onClick={() => onChange(t.key)}
              className={cn(
                'inline-flex items-center gap-2 whitespace-nowrap border-b-2 px-3 py-2.5 text-sm font-medium transition-colors',
                value === t.key ? 'border-brand-600 text-brand-700' : 'border-transparent text-ink-muted hover:border-slate-300 hover:text-ink',
              )}
            >
              {t.label}
              {t.count !== undefined && (
                <span className={cn('rounded-full px-1.5 py-0.5 text-[10px] font-semibold', value === t.key ? 'bg-brand-100 text-brand-700' : 'bg-slate-100 text-ink-muted')}>
                  {t.count}
                </span>
              )}
            </button>
          ))}
      </nav>
    </div>
  );
}

export function Stepper({ steps, current, onStepClick }: { steps: string[]; current: number; onStepClick?: (i: number) => void }) {
  return (
    <ol className="flex flex-wrap items-center gap-2">
      {steps.map((s, i) => {
        const done = i < current;
        const active = i === current;
        return (
          <li key={s} className="flex items-center gap-2">
            <button
              type="button"
              disabled={!onStepClick || i > current}
              onClick={() => onStepClick?.(i)}
              className={cn(
                'flex items-center gap-2 rounded-full px-3 py-1.5 text-xs font-medium',
                active && 'bg-brand-600 text-white',
                done && 'bg-brand-50 text-brand-700',
                !active && !done && 'bg-slate-100 text-ink-muted',
              )}
            >
              <span className={cn('flex h-5 w-5 items-center justify-center rounded-full text-[10px]', active ? 'bg-white/20' : done ? 'bg-brand-100' : 'bg-white')}>
                {done ? <Check className="h-3 w-3" /> : i + 1}
              </span>
              {s}
            </button>
            {i < steps.length - 1 && <span className="h-px w-4 bg-slate-300" aria-hidden />}
          </li>
        );
      })}
    </ol>
  );
}

export function SearchInput({ value, onChange, placeholder = 'Search…', className }: { value: string; onChange: (v: string) => void; placeholder?: string; className?: string }) {
  return (
    <div className={cn('relative', className)}>
      <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" aria-hidden />
      <Input value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} className="pl-9" aria-label={placeholder} />
    </div>
  );
}

export function FilterBar({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn('filter-bar mb-4 flex flex-wrap items-center gap-2 [&>*]:min-w-[150px]', className)}>{children}</div>;
}

/** File picker with allow-list + size validation (mirrors backend rules; backend re-validates). */
export function FileUpload({
  value,
  onChange,
  accept = env.allowedUploadTypes.join(','),
  maxMb = env.maxUploadMb,
  label = 'Click to upload or drag a file here',
}: {
  value: File | null;
  onChange: (f: File | null) => void;
  accept?: string;
  maxMb?: number;
  label?: string;
}) {
  const ref = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [drag, setDrag] = useState(false);

  const pick = (f?: File | null) => {
    setError(null);
    if (!f) return onChange(null);
    const ext = '.' + (f.name.split('.').pop() ?? '').toLowerCase();
    const allowed = accept.split(',').map((a) => a.trim().toLowerCase());
    if (!allowed.includes(ext)) return setError(`File type ${ext} is not allowed. Allowed: ${accept}`);
    if (f.size > maxMb * 1024 * 1024) return setError(`File is larger than ${maxMb} MB.`);
    onChange(f);
  };

  return (
    <div>
      {value ? (
        <div className="flex items-center justify-between rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm">
          <span className="flex min-w-0 items-center gap-2">
            <FileText className="h-4 w-4 shrink-0 text-brand-600" />
            <span className="truncate">{value.name}</span>
            <span className="shrink-0 text-xs text-ink-muted">{(value.size / 1024).toFixed(0)} KB</span>
          </span>
          <button type="button" onClick={() => pick(null)} className="rounded p-1 hover:bg-slate-200" aria-label="Remove file">
            <X className="h-4 w-4" />
          </button>
        </div>
      ) : (
        <button
          type="button"
          onClick={() => ref.current?.click()}
          onDragOver={(e) => {
            e.preventDefault();
            setDrag(true);
          }}
          onDragLeave={() => setDrag(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDrag(false);
            pick(e.dataTransfer.files?.[0]);
          }}
          className={cn('flex w-full flex-col items-center justify-center rounded-lg border-2 border-dashed px-4 py-6 text-center transition', drag ? 'border-brand-400 bg-brand-50' : 'border-slate-300 hover:border-brand-300')}
        >
          <UploadCloud className="mb-2 h-6 w-6 text-slate-400" />
          <span className="text-sm text-ink-soft">{label}</span>
          <span className="mt-1 text-xs text-ink-muted">
            {accept} · max {maxMb} MB
          </span>
        </button>
      )}
      <input ref={ref} type="file" accept={accept} className="hidden" onChange={(e) => pick(e.target.files?.[0])} />
      {error && <p className="mt-1 text-xs text-red-600">{error}</p>}
    </div>
  );
}
