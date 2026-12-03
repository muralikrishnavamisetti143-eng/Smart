import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Check, X } from 'lucide-react';
import { Avatar, Button, Card, ConfirmDialog, EmptyState, ErrorState, PageHeader, Skeleton, StatusBadge, Tabs } from '@/components/ui';
import { apiErrorMessage } from '@/lib/http';
import { usePermissions } from '@/auth/store';
import { useApiMutation } from '@/lib/query';
import { formatDateTime, fromNow } from '@/lib/utils';
import { coreApi, useChangeRequests } from '../api';
import type { ChangeRequest } from '../types';

export function ChangeRequestsPage() {
  const { user } = usePermissions();
  const [status, setStatus] = useState('pending');
  const { data, isLoading, error, refetch } = useChangeRequests(status);
  const [confirm, setConfirm] = useState<{ r: ChangeRequest; decision: 'approved' | 'rejected' } | null>(null);

  const decide = useApiMutation(({ id, decision, reason }: { id: string; decision: 'approved' | 'rejected'; reason?: string }) => coreApi.decideChange(id, decision, reason), {
    success: (r) => `Change request ${r.status}`,
    invalidate: [['change-requests'], ['employees'], ['approvals']],
    onSuccess: () => setConfirm(null),
  });

  return (
    <div>
      <PageHeader title="Profile change requests" subtitle="Employees edit personal and contact details from self-service; HR approves before the record changes." />
      <Tabs
        className="mb-5"
        value={status}
        onChange={setStatus}
        tabs={[
          { key: 'pending', label: 'Pending' },
          { key: 'approved', label: 'Approved' },
          { key: 'rejected', label: 'Rejected' },
          { key: 'all', label: 'All' },
        ]}
      />
      {isLoading ? (
        <Skeleton className="h-48 w-full" />
      ) : error ? (
        <Card><ErrorState message={apiErrorMessage(error)} onRetry={refetch} /></Card>
      ) : !data?.items.length ? (
        <Card><EmptyState title={status === 'pending' ? 'No pending requests' : 'Nothing here'} description="Self-service profile changes will appear here for review." /></Card>
      ) : (
        <div className="space-y-4">
          {data.items.map((r) => (
            <Card key={r.id}>
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="flex items-center gap-3">
                  <Avatar name={r.employee?.name} />
                  <div>
                    <Link to={`/employees/${r.employee_id}`} className="font-medium text-ink hover:underline">{r.employee?.name}</Link>
                    <p className="text-xs text-ink-muted">{r.employee?.employee_code} · {r.employee?.department} · submitted {fromNow(r.created_at)}</p>
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <StatusBadge status={r.status} />
                  {r.status === 'pending' && r.employee_id !== user?.employee_id && (
                    <>
                      <Button size="sm" variant="outline" icon={<X className="h-3.5 w-3.5" />} onClick={() => setConfirm({ r, decision: 'rejected' })}>Reject</Button>
                      <Button size="sm" variant="success" icon={<Check className="h-3.5 w-3.5" />} onClick={() => setConfirm({ r, decision: 'approved' })}>Approve</Button>
                    </>
                  )}
                </div>
              </div>
              <div className="mt-4 overflow-x-auto rounded-lg border border-slate-200">
                <table className="min-w-full text-sm">
                  <thead className="bg-slate-50 text-xs text-ink-muted">
                    <tr><th className="px-3 py-2 text-left font-medium">Field</th><th className="px-3 py-2 text-left font-medium">Current</th><th className="px-3 py-2 text-left font-medium">Requested</th></tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {r.changes.map((c) => (
                      <tr key={c.field}>
                        <td className="px-3 py-2 font-medium text-ink">{c.label}</td>
                        <td className="px-3 py-2 text-ink-muted line-through decoration-slate-300">{c.old_value ?? '—'}</td>
                        <td className="px-3 py-2 text-ink">{c.new_value}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {r.reason && <p className="mt-3 text-sm text-ink-soft">Employee note: {r.reason}</p>}
              {r.status !== 'pending' && (
                <p className="mt-2 text-xs text-ink-muted">
                  {r.status === 'approved' ? 'Approved' : 'Rejected'} by {r.decided_by_name} · {formatDateTime(r.decided_at)}
                  {r.decision_reason ? ` — ${r.decision_reason}` : ''}
                </p>
              )}
            </Card>
          ))}
        </div>
      )}

      <ConfirmDialog
        open={!!confirm}
        onClose={() => setConfirm(null)}
        title={confirm?.decision === 'approved' ? 'Approve change request?' : 'Reject change request?'}
        message={confirm?.decision === 'approved' ? `The employee record for ${confirm?.r.employee?.name} will be updated and the change audited.` : 'The employee is notified with your reason.'}
        confirmLabel={confirm?.decision === 'approved' ? 'Approve' : 'Reject'}
        tone={confirm?.decision === 'approved' ? 'success' : 'danger'}
        requireReason={confirm?.decision === 'rejected'}
        loading={decide.isPending}
        onConfirm={(reason) => confirm && decide.mutate({ id: confirm.r.id, decision: confirm.decision, reason })}
      />
    </div>
  );
}
