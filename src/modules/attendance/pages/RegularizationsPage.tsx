import { useState, type ReactNode } from 'react';
import { ArrowRight, Check, Lock, X } from 'lucide-react';
import { Link } from 'react-router-dom';
import { Alert, Button, Card, ConfirmDialog, DataTable, Drawer, EmptyState, FilterBar, PageHeader, SearchInput, Select, Skeleton, StatusBadge, Tabs, type Column } from '@/components/ui';
import { toOptions, useDepartments } from '@/api/lookups';
import { usePermissions } from '@/auth/store';
import { apiErrorMessage } from '@/lib/http';
import { formatDateTime, formatTime, fromNow } from '@/lib/utils';
import { useDayDetail, useDecideRegularization, useRegularizationInbox } from '../api';
import { REG_TYPE_LABEL } from '../constants';
import { DailyStatusBadge, EmployeeCell, LocationChip, PunchList, ShiftLabel } from '../components/shared';
import { fmtBizDate } from '../time';
import type { Regularization } from '../types';

export default function RegularizationsPage() {
  const [status, setStatus] = useState('pending');
  const [q, setQ] = useState('');
  const [department, setDepartment] = useState('');
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<Regularization | null>(null);
  const departments = useDepartments();
  const inbox = useRegularizationInbox({ status, q, department_id: department, page });

  const columns: Column<Regularization>[] = [
    { key: 'emp', header: 'Employee', cell: (r) => <EmployeeCell emp={r.employee} sub={r.employee?.department} /> },
    { key: 'date', header: 'Work date', cell: (r) => <span className="whitespace-nowrap">{fmtBizDate(r.work_date, 'ddd, DD MMM')}</span> },
    { key: 'type', header: 'Request', cell: (r) => REG_TYPE_LABEL[r.type] },
    {
      key: 'change',
      header: 'Original â†’ requested',
      cell: (r) => (
        <span className="whitespace-nowrap text-xs">
          {r.original.first_in ? formatTime(r.original.first_in) : 'â€”'}â€“{r.original.last_out ? formatTime(r.original.last_out) : 'â€”'}
          <ArrowRight className="mx-1 inline h-3 w-3" aria-hidden />
          <span className="font-medium text-ink">
            {r.requested_in ? formatTime(r.requested_in) : 'unchanged'}â€“{r.requested_out ? formatTime(r.requested_out) : 'unchanged'}
          </span>
        </span>
      ),
    },
    { key: 'raised', header: 'Raised', cell: (r) => <span className="whitespace-nowrap text-xs" title={formatDateTime(r.created_at)}>{fromNow(r.created_at)}{r.on_behalf ? ' Â· on behalf' : ''}</span> },
    { key: 'status', header: 'Status', cell: (r) => (
      <div className="flex flex-wrap gap-1">
        <StatusBadge status={r.status} />
        {r.period_locked && r.status === 'pending' && <StatusBadge status="locked" label="Period locked" />}
      </div>
    ) },
  ];

  return (
    <div>
      <PageHeader
        title="Regularisation inbox"
        subtitle={
          <span>
            Review missed or wrong punches against the original record. These requests also appear in the shared{' '}
            <Link to="/approvals" className="text-brand-700 underline">
              Approvals inbox
            </Link>
            .
          </span>
        }
      />
      <Tabs
        className="mb-4"
        value={status}
        onChange={(k) => { setStatus(k); setPage(1); }}
        tabs={[
          { key: 'pending', label: 'Pending', count: inbox.data?.pending_count },
          { key: 'approved', label: 'Approved' },
          { key: 'rejected', label: 'Rejected' },
          { key: 'cancelled', label: 'Withdrawn' },
          { key: 'all', label: 'All' },
        ]}
      />
      <FilterBar>
        <SearchInput value={q} onChange={(v) => { setQ(v); setPage(1); }} placeholder="Search employeeâ€¦" />
        <Select aria-label="Department" value={department} onChange={(e) => { setDepartment(e.target.value); setPage(1); }} options={toOptions(departments.data)} placeholder="All departments" />
      </FilterBar>
      <DataTable
        columns={columns}
        rows={inbox.data?.items}
        rowKey={(r) => r.id}
        loading={inbox.isLoading}
        error={inbox.isError ? apiErrorMessage(inbox.error) : null}
        onRetry={() => inbox.refetch()}
        onRowClick={setSelected}
        page={page}
        pageSize={inbox.data?.page_size}
        total={inbox.data?.total}
        onPageChange={setPage}
        empty={<EmptyState title={status === 'pending' ? 'Inbox zero' : 'No requests'} description={status === 'pending' ? 'No regularisation requests are waiting for you.' : 'Nothing matches these filters.'} />}
      />
      <ReviewDrawer reg={selected} onClose={() => setSelected(null)} />
    </div>
  );
}

function ReviewDrawer({ reg, onClose }: { reg: Regularization | null; onClose: () => void }) {
  const { user } = usePermissions();
  const day = useDayDetail(reg?.employee_id, reg?.work_date);
  const [decision, setDecision] = useState<'approve' | 'reject' | null>(null);
  const decide = useDecideRegularization(() => {
    setDecision(null);
    onClose();
  });
  const own = !!reg && reg.employee_id === user?.employee_id;
  const canAct = !!reg && reg.status === 'pending' && reg.can_decide && !own && !reg.period_locked;

  return (
    <Drawer
      open={!!reg}
      onClose={onClose}
      width="xl"
      title="Review regularisation"
      footer={
        canAct ? (
          <>
            <Button variant="outline" icon={<X className="h-4 w-4" />} onClick={() => setDecision('reject')}>
              Reject
            </Button>
            <Button variant="success" icon={<Check className="h-4 w-4" />} onClick={() => setDecision('approve')}>
              Approve
            </Button>
          </>
        ) : undefined
      }
    >
      {reg && (
        <div className="space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <EmployeeCell emp={reg.employee} />
            <StatusBadge status={reg.status} />
          </div>
          {own && <Alert tone="amber">This is your own request â€” it must be decided by your approver.</Alert>}
          {reg.period_locked && reg.status === 'pending' && (
            <Alert tone="red" title="Period locked">
              <span className="inline-flex items-center gap-1">
                <Lock className="h-3.5 w-3.5" /> The attendance period is locked; this request cannot be approved. Reject it and ask HR to raise an adjustment in the next open period.
              </span>
            </Alert>
          )}
          {reg.status === 'pending' && !reg.can_decide && !own && <Alert tone="blue">You can view this request but are not its approver.</Alert>}

          <Card>
            <p className="text-xs font-semibold uppercase tracking-wide text-ink-muted">{REG_TYPE_LABEL[reg.type]} Â· {fmtBizDate(reg.work_date)}</p>
            <div className="mt-3 grid gap-4 sm:grid-cols-2">
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
                <p className="text-xs font-semibold text-ink-muted">Original (recorded)</p>
                <dl className="mt-2 space-y-1.5 text-sm">
                  <Row label="Check-in" value={reg.original.first_in ? formatTime(reg.original.first_in) : 'Missing'} />
                  <Row label="Check-out" value={reg.original.last_out ? formatTime(reg.original.last_out) : 'Missing'} />
                  <Row label="Status" value={<DailyStatusBadge status={reg.original.status} />} />
                  {reg.original.location_status && <Row label="Location" value={<LocationChip status={reg.original.location_status} masked />} />}
                </dl>
              </div>
              <div className="rounded-lg border border-brand-200 bg-brand-50/50 p-3">
                <p className="text-xs font-semibold text-brand-700">Requested change</p>
                <dl className="mt-2 space-y-1.5 text-sm">
                  <Row label="Check-in" value={reg.requested_in ? formatTime(reg.requested_in) : 'No change'} highlight={!!reg.requested_in} />
                  <Row label="Check-out" value={reg.requested_out ? formatTime(reg.requested_out) : 'No change'} highlight={!!reg.requested_out} />
                  <Row label="Shift" value={<ShiftLabel shift={day.data?.record?.shift} />} />
                </dl>
              </div>
            </div>
            <div className="mt-4">
              <p className="text-xs font-medium text-ink-muted">Reason</p>
              <p className="mt-0.5 text-sm text-ink">{reg.reason}</p>
              {reg.evidence_ref && <p className="mt-1 text-xs text-ink-muted">Evidence: {reg.evidence_ref}</p>}
              <p className="mt-2 text-xs text-ink-muted">
                Raised {formatDateTime(reg.created_at)}
                {reg.on_behalf && reg.raised_by ? ` by ${reg.raised_by.name} on behalf` : ''} Â· approver {reg.approver?.name ?? 'HR'}
              </p>
            </div>
            {reg.decided_at && (
              <div className="mt-3 rounded-lg bg-slate-50 p-3 text-sm">
                {titleFor(reg.status)} by {reg.decided_by?.name ?? 'â€”'} on {formatDateTime(reg.decided_at)}
                {reg.decision_reason && <p className="mt-1 text-ink-muted">â€œ{reg.decision_reason}â€</p>}
              </div>
            )}
          </Card>

          <section>
            <h3 className="mb-1 text-sm font-semibold text-ink">Raw punches that day</h3>
            {day.isLoading ? <Skeleton className="h-20 w-full" /> : day.isError ? <p className="text-sm text-ink-muted">{apiErrorMessage(day.error)}</p> : <PunchList events={day.data?.events ?? []} />}
          </section>
        </div>
      )}
      <ConfirmDialog
        open={!!decision}
        onClose={() => setDecision(null)}
        loading={decide.isPending}
        tone={decision === 'reject' ? 'danger' : 'success'}
        title={decision === 'reject' ? 'Reject regularisation?' : 'Approve regularisation?'}
        message={decision === 'approve' ? 'The daily record will be recomputed with the requested times. Original punches are retained and the change is audited.' : 'The employee will be notified with your reason.'}
        confirmLabel={decision === 'reject' ? 'Reject' : 'Approve'}
        requireReason={decision === 'reject'}
        onConfirm={(reason) => reg && decision && decide.mutate({ id: reg.id, decision, reason })}
      />
    </Drawer>
  );
}

const titleFor = (s: string) => (s === 'approved' ? 'Approved' : s === 'rejected' ? 'Rejected' : 'Updated');

function Row({ label, value, highlight }: { label: string; value: ReactNode; highlight?: boolean }) {
  return (
    <div className="flex items-center justify-between gap-2">
      <dt className="text-ink-muted">{label}</dt>
      <dd className={highlight ? 'font-semibold text-brand-700' : 'text-ink'}>{value}</dd>
    </div>
  );
}
