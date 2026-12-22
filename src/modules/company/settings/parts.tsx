import type { ReactNode } from 'react';
import { Info, Plus } from 'lucide-react';
import { Alert, Button, SearchInput } from '@/components/ui';
import { cn } from '@/lib/utils';

/** On/off switch used in the Action column. */
export function Switch({ on, label, onChange, disabled }: { on: boolean; label: string; onChange: () => void; disabled?: boolean }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      disabled={disabled}
      onClick={(e) => {
        e.stopPropagation();
        onChange();
      }}
      className={cn('relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors disabled:opacity-50', on ? 'bg-brand-600' : 'bg-slate-300')}
    >
      <span className={cn('inline-block h-4 w-4 rounded-full bg-white shadow transition-transform', on ? 'translate-x-6' : 'translate-x-1')} />
    </button>
  );
}

/** Small heading + "+ Add New" / "Info" buttons + search on the right; the Info text shows below when open. */
export function SettingsToolbar({
  title,
  subtitle,
  onAdd,
  addLabel = 'Add New',
  info,
  infoOpen,
  onInfo,
  search,
  onSearch,
  searchPlaceholder = 'Search',
  extra,
}: {
  title: string;
  subtitle?: ReactNode;
  onAdd?: () => void;
  addLabel?: string;
  info?: ReactNode;
  infoOpen: boolean;
  onInfo: () => void;
  search?: string;
  onSearch?: (v: string) => void;
  searchPlaceholder?: string;
  extra?: ReactNode;
}) {
  return (
    <div className="mb-4">
      <h2 className="text-base font-semibold text-ink">{title}</h2>
      {subtitle && <p className="mt-0.5 text-sm text-ink-muted">{subtitle}</p>}
      <div className="mt-3 flex flex-wrap items-center gap-2">
        {onAdd && (
          <Button icon={<Plus className="h-4 w-4" />} onClick={onAdd}>
            {addLabel}
          </Button>
        )}
        {info && (
          <Button variant="outline" icon={<Info className="h-4 w-4" />} onClick={onInfo} aria-expanded={infoOpen}>
            Info
          </Button>
        )}
        {extra}
        {onSearch && <SearchInput value={search ?? ''} onChange={onSearch} placeholder={searchPlaceholder} className="w-full sm:ml-auto sm:w-64" />}
      </div>
      {info && infoOpen && (
        <Alert tone="blue" className="mt-3">
          {info}
        </Alert>
      )}
    </div>
  );
}

export const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
