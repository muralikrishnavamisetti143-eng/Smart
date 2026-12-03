import { useEffect, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { ChevronRight, RefreshCw } from 'lucide-react';
import { useQueryClient, type QueryKey } from '@tanstack/react-query';
import { Alert, Badge, Button, Card, ConfirmDialog, Skeleton, StatusBadge, Spinner } from '@/components/ui';
import { apiErrorMessage } from '@/lib/http';
import { fetchImpact, isConflict } from '../api';
import type { ImpactReport } from '../types';

export function AdminCrumbs({ items }: { items: { label: string; to?: string }[] }) {
  return (
    <nav aria-label="Breadcrumb" className="flex flex-wrap items-center gap-1">
      <Link to="/admin" className="hover:text-ink hover:underline">
        Administration
      </Link>
      {items.map((i) => (
        <span key={i.label} className="flex items-center gap-1">
          <ChevronRight className="h-3 w-3" aria-hidden />
          {i.to ? (
            <Link to={i.to} className="hover:text-ink hover:underline">
              {i.label}
            </Link>
          ) : (
            <span>{i.label}</span>
          )}
        </span>
      ))}
    </nav>
  );
}

export const ActiveBadge = ({ active }: { active: boolean }) => <StatusBadge status={active ? 'active' : 'inactive'} tone={active ? 'green' : 'gray'} />;

export const VersionBadge = ({ version, label = 'v' }: { version: number | null | undefined; label?: string }) =>
  version ? (
    <Badge tone="purple">
      {label}
      {version}
    </Badge>
  ) : (
    <Badge tone="gray">Unpublished</Badge>
  );

/** Inline banner for a 409 VERSION_CONFLICT on an editor. */
export function ConflictBanner({ error, invalidate, onReload }: { error: unknown; invalidate?: QueryKey[]; onReload?: () => void }) {
  const qc = useQueryClient();
  if (!error || !isConflict(error)) return null;
  return (
    <Alert tone="amber" title="Someone else changed this — reload" className="mb-4">
      <div className="flex flex-wrap items-center gap-3">
        <span>Your changes were not saved because a newer version exists. Reload, then re-apply your edit.</span>
        <Button
          size="sm"
          variant="outline"
          icon={<RefreshCw className="h-3.5 w-3.5" />}
          onClick={() => {
            invalidate?.forEach((k) => qc.invalidateQueries({ queryKey: k }));
            onReload?.();
          }}
        >
          Reload latest
        </Button>
      </div>
    </Alert>
  );
}

export function SectionSkeleton({ rows = 4 }: { rows?: number }) {
  return (
    <Card>
      <div className="space-y-3">
        <Skeleton className="h-5 w-48" />
        {Array.from({ length: rows }).map((_, i) => (
          <Skeleton key={i} className="h-9 w-full" />
        ))}
      </div>
    </Card>
  );
}

/**
 * Deactivate with an impact statement fetched from GET /admin/impact/{entity}/{id}.
 * When the report is blocking (e.g. facility with active staff) the confirm button is disabled.
 */
export function ImpactConfirm({
  open,
  onClose,
  entity,
  id,
  name,
  onConfirm,
  loading,
  activating,
}: {
  open: boolean;
  onClose: () => void;
  entity: ImpactReport['entity'];
  id: string | null;
  name: string;
  onConfirm: () => void;
  loading?: boolean;
  activating?: boolean;
}) {
  const [report, setReport] = useState<ImpactReport | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    if (!open || !id || activating) return;
    setReport(null);
    setErr(null);
    fetchImpact(entity, id)
      .then(setReport)
      .catch((e) => setErr(apiErrorMessage(e)));
  }, [open, id, entity, activating]);

  if (activating) {
    return (
      <ConfirmDialog
        open={open}
        onClose={onClose}
        onConfirm={onConfirm}
        loading={loading}
        title={`Reactivate ${name}?`}
        message="It becomes selectable again for new records across all modules."
        confirmLabel="Reactivate"
        tone="success"
      />
    );
  }

  const blocked = !!report?.blocking;
  return (
    <ConfirmDialog
      open={open}
      onClose={onClose}
      onConfirm={() => !blocked && onConfirm()}
      loading={loading || (!report && !err)}
      title={`Deactivate ${name}?`}
      confirmLabel={blocked ? 'Blocked' : 'Deactivate'}
      tone="danger"
      message={
        <div className="space-y-3">
          {!report && !err && (
            <div className="flex items-center gap-2 text-ink-muted">
              <Spinner className="h-4 w-4" /> Checking what this affects…
            </div>
          )}
          {err && <Alert tone="red">{err}</Alert>}
          {report && (
            <>
              <Alert tone={blocked ? 'red' : report.active_staff ? 'amber' : 'blue'} title={blocked ? 'Cannot deactivate yet' : 'Impact'}>
                {report.message}
              </Alert>
              <ul className="list-disc space-y-0.5 pl-5 text-xs text-ink-muted">
                <li>
                  Active staff: {report.active_staff} (all-time {report.total_staff})
                </li>
                {report.departments !== undefined && <li>Active departments: {report.departments}</li>}
                {report.child_departments !== undefined && <li>Active sub-departments: {report.child_departments}</li>}
                <li>Records are never deleted — history keeps the value; it just can't be picked for new records.</li>
              </ul>
            </>
          )}
        </div>
      }
    />
  );
}

export function Hint({ children }: { children: ReactNode }) {
  return <p className="text-xs text-ink-muted">{children}</p>;
}

export function KeyValue({ k, v }: { k: ReactNode; v: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-3 py-1.5 text-sm">
      <span className="text-ink-muted">{k}</span>
      <span className="text-right font-medium text-ink">{v}</span>
    </div>
  );
}

export function Toggle({ checked, onChange, label, disabled, id }: { checked: boolean; onChange: (v: boolean) => void; label?: ReactNode; disabled?: boolean; id?: string }) {
  return (
    <label className="inline-flex cursor-pointer items-center gap-2 text-sm text-ink-soft">
      <button
        id={id}
        type="button"
        role="switch"
        aria-checked={checked}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 disabled:opacity-50 ${checked ? 'bg-brand-600' : 'bg-slate-300'}`}
      >
        <span className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition ${checked ? 'translate-x-4' : 'translate-x-0.5'}`} />
      </button>
      {label}
    </label>
  );
}

export const today = () => new Date().toISOString().slice(0, 10);
