import { Link, useNavigate } from 'react-router-dom';
import { Building2, IndianRupee, Inbox, Plus, Users } from 'lucide-react';
import { Button, Card, CardHeader, EmptyState, ErrorState, PageHeader, ProgressBar, Skeleton, StatCard } from '@/components/ui';
import { apiErrorMessage } from '@/lib/http';
import { dayjs, formatDate, formatMoney } from '@/lib/utils';
import { useDashboard, type Company } from '../api';
import { StateBadge } from '../components';

function CompanyRows({ rows, meta }: { rows: Company[]; meta: (c: Company) => string }) {
  return (
    <ul className="divide-y divide-slate-100">
      {rows.map((c) => (
        <li key={c.id}>
          <Link to={`/platform/companies/${c.id}`} className="flex items-center justify-between gap-3 py-2.5 text-sm hover:text-brand-700">
            <span className="min-w-0">
              <span className="block truncate font-medium">{c.name}</span>
              <span className="block text-xs text-ink-muted">{meta(c)}</span>
            </span>
            <StateBadge state={c.subscription_state} />
          </Link>
        </li>
      ))}
    </ul>
  );
}

export default function DashboardPage() {
  const q = useDashboard();
  const navigate = useNavigate();
  const d = q.data;
  const peak = Math.max(1, ...(d?.collections.map((c) => Number(c.amount)) ?? []));
  return (
    <div>
      <PageHeader
        title="Dashboard"
        subtitle="All companies on the platform."
        actions={
          <Button icon={<Plus className="h-4 w-4" />} onClick={() => navigate('/platform/companies?new=1')}>
            New company
          </Button>
        }
      />
      {q.error ? (
        <Card>
          <ErrorState message={apiErrorMessage(q.error)} onRetry={() => q.refetch()} />
        </Card>
      ) : !d ? (
        <Skeleton className="h-64 w-full" />
      ) : (
        <div className="space-y-6">
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <StatCard label="Companies" value={d.companies} icon={Building2} hint={`${d.by_state.active ?? 0} active, ${d.by_state.trial ?? 0} on trial, ${(d.by_state.expired ?? 0) + (d.by_state.suspended ?? 0)} stopped`} onClick={() => navigate('/platform/companies')} />
            <StatCard label="Employees in all companies" value={d.employees} icon={Users} tone="green" />
            <StatCard label="Monthly recurring revenue" value={formatMoney(d.monthly_recurring, d.currency)} icon={IndianRupee} tone="purple" hint="Active subscriptions, before GST" />
            <StatCard label="Open company requests" value={d.open_requests} icon={Inbox} tone={d.open_requests ? 'amber' : 'gray'} onClick={() => navigate('/platform/requests')} />
          </div>
          <div className="grid gap-4 lg:grid-cols-3">
            <Card>
              <CardHeader title="Collections" subtitle="Payments recorded in the last 6 months, including GST" />
              <ul className="space-y-3">
                {d.collections.map((c) => (
                  <li key={c.month}>
                    <div className="mb-1 flex justify-between text-sm">
                      <span className="text-ink-soft">{dayjs(`${c.month}-01`).format('MMM YYYY')}</span>
                      <span className="font-medium">{formatMoney(c.amount, d.currency)}</span>
                    </div>
                    <ProgressBar value={Number(c.amount)} max={peak} label={`Collected in ${c.month}`} />
                  </li>
                ))}
              </ul>
            </Card>
            <Card>
              <CardHeader title="Ending within 30 days" subtitle="Subscriptions and trials to follow up" />
              {d.expiring.length ? <CompanyRows rows={d.expiring} meta={(c) => `Ends ${formatDate(c.subscription.ends_on)}`} /> : <EmptyState title="Nothing ending soon" />}
            </Card>
            <Card>
              <CardHeader title="Newest companies" />
              <CompanyRows rows={d.recent} meta={(c) => `${c.subscription.plan_name ?? 'No plan'}, ${c.employees.used} employees`} />
            </Card>
          </div>
        </div>
      )}
    </div>
  );
}
