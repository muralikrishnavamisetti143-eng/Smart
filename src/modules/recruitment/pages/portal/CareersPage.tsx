import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Briefcase, CalendarDays, MapPin } from 'lucide-react';
import { Badge, Card, EmptyState, ErrorState, SearchInput, Select, Skeleton } from '@/components/ui';
import { apiErrorMessage } from '@/lib/http';
import { formatDate, titleCase } from '@/lib/utils';
import { usePortalCompany, usePortalJobs } from '../../api';
import { EMPLOYMENT_TYPE_OPTIONS } from '../../components/shared';
import { PortalLayout } from './PortalLayout';

export default function CareersPage() {
  const [q, setQ] = useState('');
  const [dept, setDept] = useState('');
  const [type, setType] = useState('');
  const [fac, setFac] = useState('');
  const jobs = usePortalJobs({ q: q || undefined, department_id: dept || undefined, employment_type: type || undefined, facility_id: fac || undefined });
  const facets = jobs.data?.facets;
  const company = usePortalCompany().data?.name;

  return (
    <PortalLayout>
      <section className="mb-8 rounded-2xl bg-gradient-to-br from-brand-600 to-brand-800 px-6 py-10 text-white">
        <h1 className="text-2xl font-semibold sm:text-3xl">Care is a team effort. Join ours.</h1>
        <p className="mt-2 max-w-xl text-sm text-white/80">Explore open clinical and non-clinical roles{company ? ` at ${company}` : ''}.</p>
      </section>

      <div className="mb-5 grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
        <SearchInput value={q} onChange={setQ} placeholder="Search roles or keywords" />
        <Select value={dept} onChange={(e) => setDept(e.target.value)} placeholder="All departments" options={(facets?.departments ?? []).filter((d) => d.id).map((d) => ({ value: d.id!, label: d.name ?? d.id! }))} aria-label="Department" />
        <Select value={type} onChange={(e) => setType(e.target.value)} placeholder="All employment types" options={EMPLOYMENT_TYPE_OPTIONS} aria-label="Employment type" />
        <Select value={fac} onChange={(e) => setFac(e.target.value)} placeholder="All locations" options={(facets?.facilities ?? []).filter((f) => f.id).map((f) => ({ value: f.id!, label: f.name ?? f.id! }))} aria-label="Location" />
      </div>

      {jobs.isLoading ? (
        <div className="space-y-3">
          {Array.from({ length: 3 }).map((_, i) => (
            <Skeleton key={i} className="h-28" />
          ))}
        </div>
      ) : jobs.isError ? (
        <ErrorState message={apiErrorMessage(jobs.error)} onRetry={() => jobs.refetch()} />
      ) : !jobs.data?.items.length ? (
        <Card>
          <EmptyState icon={Briefcase} title="No openings match your search" description="Try different keywords or check back soon — new roles are posted regularly." />
        </Card>
      ) : (
        <>
          <p className="mb-3 text-sm text-ink-muted">
            {jobs.data.total} open position{jobs.data.total === 1 ? '' : 's'}
          </p>
          <ul className="space-y-3">
            {jobs.data.items.map((j) => (
              <li key={j.id}>
                <Link to={`/careers/${j.slug}`} className="block rounded-xl border border-slate-200 bg-white p-5 shadow-card transition hover:border-brand-300 hover:shadow focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <h2 className="text-base font-semibold text-ink">{j.title}</h2>
                      <p className="mt-0.5 text-sm text-ink-muted">{j.department_name}</p>
                    </div>
                    <Badge tone="blue">{titleCase(j.employment_type)}</Badge>
                  </div>
                  <p className="mt-2 line-clamp-2 text-sm text-ink-soft">{j.description}</p>
                  <div className="mt-3 flex flex-wrap gap-4 text-xs text-ink-muted">
                    <span className="inline-flex items-center gap-1">
                      <MapPin className="h-3.5 w-3.5" aria-hidden /> {j.location}
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <CalendarDays className="h-3.5 w-3.5" aria-hidden /> Apply by {formatDate(j.closing_at)}
                    </span>
                  </div>
                </Link>
              </li>
            ))}
          </ul>
        </>
      )}
    </PortalLayout>
  );
}
