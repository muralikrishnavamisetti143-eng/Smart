import { useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { BarChart3, CalendarClock, ClipboardList, FileBarChart2, Landmark, Lock, ShieldCheck, Sparkles, Users, Wallet, type LucideIcon } from 'lucide-react';
import { Badge, Button, Card, EmptyState, ErrorState, PageHeader, SearchInput, Skeleton, Tabs } from '@/components/ui';
import { Can } from '@/auth/guards';
import { apiErrorMessage } from '@/lib/http';
import { useReportCatalog } from '../api';
import type { ReportCategory, ReportDef } from '../types';

export const CATEGORY_META: Record<ReportCategory, { label: string; icon: LucideIcon }> = {
  attendance: { label: 'Attendance', icon: ClipboardList },
  roster: { label: 'Roster', icon: CalendarClock },
  leave: { label: 'Leave', icon: CalendarClock },
  payroll: { label: 'Payroll', icon: Wallet },
  statutory: { label: 'Statutory', icon: Landmark },
  compliance: { label: 'Compliance', icon: ShieldCheck },
  workforce: { label: 'Workforce', icon: Users },
};
const ORDER: ReportCategory[] = ['attendance', 'roster', 'leave', 'payroll', 'statutory', 'compliance', 'workforce'];

export function ReportCard({ r }: { r: ReportDef }) {
  const Icon = r.kind === 'adhoc' ? Sparkles : CATEGORY_META[r.category].icon;
  return (
    <Link to={`/reports/${r.id}`} className="group block rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500">
      <Card className="h-full transition group-hover:border-brand-300">
        <div className="flex items-start gap-3">
          <span className="rounded-lg bg-brand-50 p-2 text-brand-600">
            <Icon className="h-4 w-4" aria-hidden />
          </span>
          <div className="min-w-0">
            <p className="font-medium text-ink group-hover:text-brand-700">{r.name}</p>
            <p className="mt-0.5 line-clamp-2 text-xs text-ink-muted">{r.description}</p>
            <div className="mt-2 flex flex-wrap gap-1">
              {r.locked && <Badge tone="purple" icon={<Lock className="h-3 w-3" aria-hidden />}>Locked template</Badge>}
              {r.sign_off_required && <Badge tone="amber">Sign-off</Badge>}
              {r.kind === 'adhoc' && <Badge tone="teal">Ad-hoc{r.owner_name ? ` · ${r.owner_name}` : ''}</Badge>}
              {r.columns.some((c) => c.type === 'masked') && <Badge tone="gray" icon={<Lock className="h-3 w-3" aria-hidden />}>Masked fields</Badge>}
            </div>
          </div>
        </div>
      </Card>
    </Link>
  );
}

export function ReportCatalogPage() {
  const q = useReportCatalog();
  const [sp, setSp] = useSearchParams();
  const cat = sp.get('category') ?? 'all';
  const [search, setSearch] = useState('');
  const items = useMemo(
    () =>
      (q.data ?? []).filter((r) => (cat === 'all' ? true : cat === 'adhoc' ? r.kind === 'adhoc' : r.category === cat && r.kind !== 'adhoc')).filter((r) => !search || (r.name + ' ' + r.description).toLowerCase().includes(search.toLowerCase())),
    [q.data, cat, search],
  );
  const count = (c: string) => (q.data ?? []).filter((r) => (c === 'adhoc' ? r.kind === 'adhoc' : r.category === c && r.kind !== 'adhoc')).length;

  return (
    <div>
      <PageHeader
        title="Reports"
        subtitle="Governed report catalogue — you only see reports your role may run. Every run and export is audited."
        actions={
          <>
            <Link to="/reports/my-reports">
              <Button variant="outline" icon={<FileBarChart2 className="h-4 w-4" />}>
                My reports
              </Button>
            </Link>
            <Can permission="reports.build">
              <Link to="/reports/builder">
                <Button icon={<BarChart3 className="h-4 w-4" />}>Build a report</Button>
              </Link>
            </Can>
          </>
        }
      />
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <SearchInput value={search} onChange={setSearch} placeholder="Search reports…" className="w-full max-w-sm" />
      </div>
      <Tabs
        className="mb-5"
        value={cat}
        onChange={(k) => setSp(k === 'all' ? {} : { category: k }, { replace: true })}
        tabs={[
          { key: 'all', label: 'All', count: q.data?.length },
          ...ORDER.map((c) => ({ key: c, label: CATEGORY_META[c].label, count: count(c), hidden: !count(c) })),
          { key: 'adhoc', label: 'Ad-hoc', count: count('adhoc'), hidden: !count('adhoc') },
        ]}
      />
      {q.isLoading ? (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {Array.from({ length: 9 }).map((_, i) => (
            <Skeleton key={i} className="h-28" />
          ))}
        </div>
      ) : q.error ? (
        <Card>
          <ErrorState message={apiErrorMessage(q.error)} onRetry={() => q.refetch()} />
        </Card>
      ) : !items.length ? (
        <Card>
          <EmptyState icon={FileBarChart2} title="No reports found" description={search ? 'Try a different search.' : 'No reports in this category are available to your role.'} />
        </Card>
      ) : cat === 'all' && !search ? (
        <div className="space-y-8">
          {[...ORDER, 'adhoc' as const].map((c) => {
            const list = items.filter((r) => (c === 'adhoc' ? r.kind === 'adhoc' : r.category === c && r.kind !== 'adhoc'));
            if (!list.length) return null;
            return (
              <section key={c}>
                <h2 className="mb-3 text-sm font-semibold text-ink">{c === 'adhoc' ? 'Ad-hoc (shared with you)' : CATEGORY_META[c].label}</h2>
                <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                  {list.map((r) => (
                    <ReportCard key={r.id} r={r} />
                  ))}
                </div>
              </section>
            );
          })}
        </div>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {items.map((r) => (
            <ReportCard key={r.id} r={r} />
          ))}
        </div>
      )}
    </div>
  );
}
