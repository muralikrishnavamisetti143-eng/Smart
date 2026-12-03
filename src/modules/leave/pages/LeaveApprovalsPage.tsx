import { useState } from 'react';
import { AlertTriangle, CheckCircle2, Inbox } from 'lucide-react';
import { usePermissions } from '@/auth/store';
import { Avatar, Badge, DataTable, EmptyState, FilterBar, PageHeader, SearchInput, Select, StatusBadge, Tabs, type Column } from '@/components/ui';
import { apiErrorMessage } from '@/lib/http';
import { fromNow } from '@/lib/utils';
import { useLeaveQueue, useLeaveTypes, type QueueRow } from '../api';
import { LeaveRequestDrawer } from '../components/LeaveRequestDrawer';
import { LeaveTabs, dateRange, toneOf } from '../components/shared';

export default function LeaveApprovalsPage() {
  const { can } = usePermissions();
  const [status, setStatus] = useState('pending');
  const [scope, setScope] = useState('mine');
  const [q, setQ] = useState('');
  const [type, setType] = useState('');
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState<string | null>(null);
  const types = useLeaveTypes();
  const query = useLeaveQueue({ status, scope, q: q || undefined, type_code: type || undefined, page });

  const cols: Column<QueueRow>[] = [
    {
      key: 'emp',
      header: 'Employee',
      cell: (r) => (
        <span className="flex items-center gap-2">
          <Avatar name={r.employee?.name} size="sm" />
          <span>
            <span className="block font-medium text-ink">{r.employee?.name}</span>
            <span className="block text-xs text-ink-muted">{r.employee?.department}</span>
          </span>
        </span>
      ),
    },
    { key: 'type', header: 'Type', cell: (r) => <Badge tone={toneOf(types.data?.find((t) => t.code === r.type_code)?.color)}>{r.type_name}</Badge> },
    { key: 'dates', header: 'Dates', cell: (r) => dateRange(r.start_date, r.end_date) },
    { key: 'days', header: 'Days', align: 'right', cell: (r) => r.days },
    {
      key: 'impact',
      header: 'Roster impact',
      cell: (r) =>
        r.shift_count === 0 ? (
          <span className="text-xs text-ink-muted">No shifts</span>
        ) : r.coverage_risk === 'below_min' ? (
          <Badge tone="red" icon={<AlertTriangle className="h-3 w-3" />}>
            {r.shift_count} shift(s) · below min
          </Badge>
        ) : r.coverage_risk === 'warning' ? (
          <Badge tone="amber" icon={<AlertTriangle className="h-3 w-3" />}>
            {r.shift_count} shift(s) · at minimum
          </Badge>
        ) : (
          <Badge tone="green" icon={<CheckCircle2 className="h-3 w-3" />}>
            {r.shift_count} shift(s) · covered
          </Badge>
        ),
    },
    { key: 'status', header: 'Status', cell: (r) => <StatusBadge status={r.status} /> },
    { key: 'age', header: status === 'pending' ? 'Waiting' : 'Updated', cell: (r) => <span className="text-xs">{fromNow(status === 'pending' ? r.created_at : r.updated_at)}</span> },
  ];

  return (
    <div>
      <PageHeader title="Leave" subtitle="Approve requests with full balance and roster-coverage context" />
      <LeaveTabs />
      <Tabs
        className="mb-4"
        value={status}
        onChange={(s) => {
          setStatus(s);
          setPage(1);
        }}
        tabs={[
          { key: 'pending', label: 'Pending', count: status === 'pending' ? query.data?.total : undefined },
          { key: 'approved', label: 'Approved' },
          { key: 'rejected', label: 'Rejected' },
          { key: 'cancelled', label: 'Cancelled' },
        ]}
      />
      <FilterBar>
        <SearchInput value={q} onChange={(v) => (setQ(v), setPage(1))} placeholder="Search employee…" className="w-64" />
        <Select aria-label="Leave type" value={type} onChange={(e) => (setType(e.target.value), setPage(1))} placeholder="All types" options={(types.data ?? []).map((t) => ({ value: t.code, label: t.name }))} className="w-48" />
        {status === 'pending' && can(['leave.manage', 'leave.view']) && (
          <Select
            aria-label="Scope"
            value={scope}
            onChange={(e) => (setScope(e.target.value), setPage(1))}
            options={[
              { value: 'mine', label: 'Awaiting my decision' },
              { value: 'all', label: 'All pending in my scope' },
            ]}
            className="w-56"
          />
        )}
      </FilterBar>
      <DataTable
        columns={cols}
        rows={query.data?.items}
        rowKey={(r) => r.id}
        loading={query.isLoading}
        error={query.isError ? apiErrorMessage(query.error) : null}
        onRetry={() => query.refetch()}
        onRowClick={(r) => setOpen(r.id)}
        page={page}
        pageSize={query.data?.page_size}
        total={query.data?.total}
        onPageChange={setPage}
        empty={<EmptyState icon={Inbox} title={status === 'pending' ? 'All caught up' : 'Nothing here'} description={status === 'pending' ? 'No leave requests are waiting for your decision.' : undefined} />}
      />
      <LeaveRequestDrawer id={open} onClose={() => setOpen(null)} />
    </div>
  );
}
