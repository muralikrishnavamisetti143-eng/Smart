import { Link } from 'react-router-dom';
import { ChevronRight, Database, Network } from 'lucide-react';
import { Badge, Card, EmptyState, ErrorState, PageHeader, Skeleton } from '@/components/ui';
import { apiErrorMessage } from '@/lib/http';
import { useMasterTypes } from '../api';
import { AdminCrumbs } from '../components/common';

export default function MasterTypesPage() {
  const { data, isLoading, error, refetch } = useMasterTypes();
  return (
    <div>
      <PageHeader
        breadcrumbs={<AdminCrumbs items={[{ label: 'Master data' }]} />}
        title="Master data"
        subtitle="Reference lists used across modules. New values are available everywhere immediately; values in use are deactivated, not deleted."
      />
      <Link to="/admin/org" className="mb-4 flex items-center justify-between rounded-xl border border-slate-200 bg-white p-4 shadow-card hover:border-brand-300">
        <span className="flex items-center gap-3">
          <span className="rounded-lg bg-teal-50 p-2 text-teal-600">
            <Network className="h-5 w-5" aria-hidden />
          </span>
          <span>
            <span className="block font-medium text-ink">Departments, designations & grades</span>
            <span className="block text-sm text-ink-muted">Organisation structure lists live in Org structure.</span>
          </span>
        </span>
        <ChevronRight className="h-4 w-4 text-ink-muted" aria-hidden />
      </Link>
      {error ? (
        <Card>
          <ErrorState message={apiErrorMessage(error)} onRetry={() => refetch()} />
        </Card>
      ) : isLoading ? (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {Array.from({ length: 6 }).map((_, i) => (
            <Skeleton key={i} className="h-24" />
          ))}
        </div>
      ) : !data?.length ? (
        <Card>
          <EmptyState icon={Database} title="No master lists configured" />
        </Card>
      ) : (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {data.map((t) => (
            <Link key={t.type} to={`/admin/master/${t.type}`} className="group rounded-xl border border-slate-200 bg-white p-4 shadow-card transition hover:border-brand-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500">
              <div className="flex items-start justify-between gap-2">
                <p className="font-medium text-ink group-hover:text-brand-700">{t.label}</p>
                <Badge tone="gray">{t.owner_module}</Badge>
              </div>
              <p className="mt-1 text-sm text-ink-muted">{t.description}</p>
              <p className="mt-3 text-xs text-ink-soft">
                <span className="font-semibold">{t.active_count}</span> active · {t.count - t.active_count} inactive
              </p>
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}
