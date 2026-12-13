import { useState } from 'react';
import { Button, ConfirmDialog, DataTable, EmptyState, PageHeader, StatusBadge, Tabs, type Column } from '@/components/ui';
import { apiErrorMessage, http } from '@/lib/http';
import { useApiMutation } from '@/lib/query';
import { formatDateTime } from '@/lib/utils';
import { PLATFORM_KEYS, useRequests, type SeatRequest } from '../api';

export default function RequestsPage() {
  const [status, setStatus] = useState('open');
  const q = useRequests(status);
  const [pick, setPick] = useState<{ r: SeatRequest; decision: 'approve' | 'decline' } | null>(null);
  const decide = useApiMutation(async (note?: string) => (await http.post(`/platform/requests/${pick!.r.id}/decide`, { decision: pick!.decision, note })).data, {
    success: 'Request answered',
    invalidate: PLATFORM_KEYS,
    onSuccess: () => setPick(null),
  });
  const cols: Column<SeatRequest>[] = [
    { key: 'co', header: 'Company', cell: (r) => <span className="font-medium text-ink">{r.company}</span> },
    { key: 'what', header: 'Employee limit', cell: (r) => `${r.current_limit} to ${r.employee_limit}` },
    { key: 'note', header: 'Note', cell: (r) => r.company_note ?? '—' },
    { key: 'by', header: 'Requested', cell: (r) => `${r.requested_by}, ${formatDateTime(r.created_at)}` },
    {
      key: 'act',
      header: 'Status',
      align: 'right',
      cell: (r) =>
        r.status === 'open' ? (
          <span className="inline-flex gap-2">
            <Button size="sm" onClick={() => setPick({ r, decision: 'approve' })}>
              Approve
            </Button>
            <Button size="sm" variant="outline" onClick={() => setPick({ r, decision: 'decline' })}>
              Decline
            </Button>
          </span>
        ) : (
          <StatusBadge status={r.status} />
        ),
    },
  ];
  const approve = pick?.decision === 'approve';
  return (
    <div>
      <PageHeader title="Company Requests" subtitle="Companies asking to add more employees." />
      <Tabs className="mb-4" value={status} onChange={setStatus} tabs={[{ key: 'open', label: 'Open' }, { key: 'approved', label: 'Approved' }, { key: 'declined', label: 'Declined' }]} />
      <DataTable columns={cols} rows={q.data} rowKey={(r) => r.id} loading={q.isLoading} error={q.error ? apiErrorMessage(q.error) : null} onRetry={() => q.refetch()} empty={<EmptyState title="No requests" />} />
      <ConfirmDialog
        open={!!pick}
        onClose={() => setPick(null)}
        title={approve ? `Raise the limit of ${pick!.r.company}?` : `Decline the request of ${pick?.r.company}?`}
        message={approve ? `The company can have ${pick!.r.employee_limit} employees at once. The next bill is based on the new limit.` : 'The company sees your reason.'}
        requireReason={!approve}
        tone={approve ? 'primary' : 'danger'}
        confirmLabel={approve ? 'Approve' : 'Decline'}
        loading={decide.isPending}
        onConfirm={(note) => decide.mutate(note)}
      />
    </div>
  );
}
