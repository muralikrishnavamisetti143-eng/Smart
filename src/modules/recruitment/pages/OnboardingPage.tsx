import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { CheckCircle2, ClipboardCheck, Clock, ShieldAlert, UserCheck } from 'lucide-react';
import { Badge, DataTable, EmptyState, FilterBar, PageHeader, ProgressBar, SearchInput, StatCard, StatusBadge, Tabs, type Column } from '@/components/ui';
import { apiErrorMessage } from '@/lib/http';
import { daysUntil, formatDate } from '@/lib/utils';
import { useOnboardingList } from '../api';
import type { Onboarding } from '../types';

export default function OnboardingPage() {
  const nav = useNavigate();
  const [tab, setTab] = useState('active');
  const [q, setQ] = useState('');
  const all = useOnboardingList({ page_size: 200 });
  const rows = (all.data?.items ?? []).filter((o) => (tab === 'active' ? o.status !== 'activated' : tab === 'blocked' ? o.status !== 'activated' && !o.gate.passed : o.status === 'activated')).filter((o) => !q || `${o.candidate_name} ${o.job_title}`.toLowerCase().includes(q.toLowerCase()));
  const items = all.data?.items ?? [];
  const activeItems = items.filter((o) => o.status !== 'activated');

  const columns: Column<Onboarding>[] = [
    {
      key: 'name',
      header: 'New joiner',
      cell: (o) => (
        <div>
          <p className="font-medium text-ink">{o.candidate_name}</p>
          <p className="text-xs text-ink-muted">
            {o.designation_name} · {o.department_name}
          </p>
        </div>
      ),
    },
    {
      key: 'join',
      header: 'Joining',
      cell: (o) => {
        const d = daysUntil(o.joining_date);
        return (
          <div>
            <p>{formatDate(o.joining_date)}</p>
            {o.status !== 'activated' && d !== null && <p className={d < 0 ? 'text-xs font-medium text-red-700' : d <= 7 ? 'text-xs font-medium text-amber-700' : 'text-xs text-ink-muted'}>{d < 0 ? `${-d} days ago` : d === 0 ? 'Today' : `in ${d} days`}</p>}
          </div>
        );
      },
    },
    { key: 'clin', header: 'Type', cell: (o) => (o.clinical ? <Badge tone="teal">Clinical — licence gated</Badge> : <Badge>Non-clinical</Badge>) },
    {
      key: 'progress',
      header: 'Progress',
      cell: (o) => (
        <div className="w-32">
          <ProgressBar value={o.progress} tone={o.progress === 100 ? 'green' : 'blue'} label="Onboarding progress" />
          <p className="mt-1 text-xs text-ink-muted">{o.progress}%</p>
        </div>
      ),
    },
    {
      key: 'gate',
      header: 'Activation gate',
      cell: (o) =>
        o.status === 'activated' ? (
          <span className="font-mono text-xs text-ink">{o.employee_code}</span>
        ) : o.gate.passed ? (
          <Badge tone="green" icon={<CheckCircle2 className="h-3 w-3" aria-hidden />}>
            Ready to activate
          </Badge>
        ) : (
          <Badge tone="red" icon={<ShieldAlert className="h-3 w-3" aria-hidden />}>
            {o.gate.missing.length} blocking
          </Badge>
        ),
    },
    {
      key: 'overdue',
      header: 'Tasks',
      cell: (o) => {
        const overdue = o.tasks.filter((t) => t.overdue).length;
        const done = o.tasks.filter((t) => t.status === 'completed').length;
        return (
          <span className="text-xs">
            {done}/{o.tasks.length} done{overdue > 0 && <span className="ml-1 font-medium text-red-700">· {overdue} overdue</span>}
          </span>
        );
      },
    },
    { key: 'status', header: 'Status', cell: (o) => <StatusBadge status={o.status} /> },
  ];

  return (
    <div>
      <PageHeader title="Onboarding" subtitle="Pre-boarding, document & credential collection, verification and activation into Core HR." />
      <div className="mb-6 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard label="In onboarding" value={activeItems.length} icon={ClipboardCheck} />
        <StatCard label="Blocked from activation" value={activeItems.filter((o) => !o.gate.passed).length} icon={ShieldAlert} tone="red" onClick={() => setTab('blocked')} />
        <StatCard label="Credentials pending" value={activeItems.reduce((s, o) => s + o.credentials.filter((c) => c.verification_status === 'pending').length, 0)} icon={Clock} tone="amber" />
        <StatCard label="Activated" value={items.filter((o) => o.status === 'activated').length} icon={UserCheck} tone="green" onClick={() => setTab('done')} />
      </div>
      <Tabs
        className="mb-4"
        value={tab}
        onChange={setTab}
        tabs={[
          { key: 'active', label: 'In progress', count: activeItems.length },
          { key: 'blocked', label: 'Blocked' },
          { key: 'done', label: 'Activated' },
        ]}
      />
      <FilterBar>
        <SearchInput value={q} onChange={setQ} placeholder="Search joiner or role" className="w-64" />
      </FilterBar>
      <DataTable
        columns={columns}
        rows={all.data ? rows : undefined}
        rowKey={(o) => o.id}
        loading={all.isLoading}
        error={all.isError ? apiErrorMessage(all.error) : null}
        onRetry={() => all.refetch()}
        onRowClick={(o) => nav(`/recruitment/onboarding/${o.id}`)}
        empty={<EmptyState icon={ClipboardCheck} title="No joiners here" description="Onboarding starts when a candidate accepts an offer." />}
      />
    </div>
  );
}
