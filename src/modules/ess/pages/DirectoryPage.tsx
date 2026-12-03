import { useEffect, useState } from 'react';
import { Mail, Phone, Search } from 'lucide-react';
import { Avatar, Button, Card, EmptyState, ErrorState, FilterBar, PageHeader, SearchInput, Select, Skeleton } from '@/components/ui';
import { toOptions, useDepartments, useFacilities } from '@/api/lookups';
import { apiErrorMessage } from '@/lib/http';
import { useDirectory } from '../api';
import { BirthdaysWidget } from '../components/BirthdaysWidget';

const PAGE_SIZE = 24;

function useDebounced<T>(value: T, ms = 300) {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

export default function DirectoryPage() {
  const [q, setQ] = useState('');
  const [facility, setFacility] = useState('');
  const [department, setDepartment] = useState('');
  const [page, setPage] = useState(1);
  const dq = useDebounced(q);
  const facilities = useFacilities();
  const departments = useDepartments(facility || undefined);
  const list = useDirectory({ q: dq || undefined, facility_id: facility || undefined, department_id: department || undefined, page, page_size: PAGE_SIZE });
  const pages = list.data ? Math.max(1, Math.ceil(list.data.total / PAGE_SIZE)) : 1;

  return (
    <div>
      <PageHeader title="Staff directory" subtitle="Official contact details of colleagues. Personal details are never shown here." />
      <div className="grid gap-6 xl:grid-cols-4">
        <div className="xl:col-span-3">
          <FilterBar>
            <SearchInput
              value={q}
              onChange={(v) => {
                setQ(v);
                setPage(1);
              }}
              placeholder="Search name, department or designation…"
              className="w-full sm:w-80"
            />
            <Select
              aria-label="Facility"
              className="w-full sm:w-56"
              value={facility}
              placeholder="All facilities"
              onChange={(e) => {
                setFacility(e.target.value);
                setDepartment('');
                setPage(1);
              }}
              options={toOptions(facilities.data)}
            />
            <Select
              aria-label="Department"
              className="w-full sm:w-56"
              value={department}
              placeholder="All departments"
              onChange={(e) => {
                setDepartment(e.target.value);
                setPage(1);
              }}
              options={toOptions(departments.data)}
            />
          </FilterBar>

          {list.isLoading && (
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {Array.from({ length: 6 }).map((_, i) => (
                <Card key={i} className="space-y-2">
                  <Skeleton className="h-9 w-9 rounded-full" />
                  <Skeleton className="h-4 w-2/3" />
                  <Skeleton className="h-3 w-1/2" />
                </Card>
              ))}
            </div>
          )}
          {list.isError && (
            <Card>
              <ErrorState message={apiErrorMessage(list.error)} onRetry={() => list.refetch()} />
            </Card>
          )}
          {list.data && list.data.items.length === 0 && (
            <Card>
              <EmptyState icon={Search} title="No colleagues found" description="Try a different name or clear the filters." />
            </Card>
          )}
          {list.data && list.data.items.length > 0 && (
            <>
              <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {list.data.items.map((p) => (
                  <li key={p.id} className="rounded-xl border border-slate-200 bg-white p-4 shadow-card">
                    <div className="flex items-start gap-3">
                      <Avatar name={p.name} />
                      <div className="min-w-0">
                        <p className="truncate font-medium text-ink">{p.name}</p>
                        <p className="truncate text-xs text-ink-muted">{p.designation}</p>
                        <p className="truncate text-xs text-ink-muted">
                          {p.department}
                          {p.facility ? ` · ${p.facility}` : ''}
                        </p>
                      </div>
                    </div>
                    <div className="mt-3 space-y-1.5 text-sm">
                      <a href={`tel:${p.official_phone.replace(/\s/g, '')}`} className="flex items-center gap-2 text-ink-soft hover:text-brand-700">
                        <Phone className="h-3.5 w-3.5 shrink-0 text-ink-muted" aria-hidden /> <span className="truncate">{p.official_phone}</span>
                      </a>
                      <a href={`mailto:${p.official_email}`} className="flex items-center gap-2 text-ink-soft hover:text-brand-700">
                        <Mail className="h-3.5 w-3.5 shrink-0 text-ink-muted" aria-hidden /> <span className="truncate">{p.official_email}</span>
                      </a>
                    </div>
                  </li>
                ))}
              </ul>
              {pages > 1 && (
                <div className="mt-4 flex items-center justify-end gap-2 text-xs text-ink-muted">
                  <span>
                    {list.data.total} people · page {page} of {pages}
                  </span>
                  <Button size="sm" variant="outline" disabled={page <= 1} onClick={() => setPage(page - 1)}>
                    Previous
                  </Button>
                  <Button size="sm" variant="outline" disabled={page >= pages} onClick={() => setPage(page + 1)}>
                    Next
                  </Button>
                </div>
              )}
            </>
          )}
        </div>
        <div>
          <BirthdaysWidget />
        </div>
      </div>
    </div>
  );
}
