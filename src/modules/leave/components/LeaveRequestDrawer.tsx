import { useState } from 'react';
import { CheckCircle2, Paperclip, Lock, XCircle, Ban } from 'lucide-react';
import { usePermissions } from '@/auth/store';
import { Alert, Avatar, Badge, Button, Card, Checkbox, ConfirmDialog, DescriptionList, Drawer, ErrorState, Skeleton, StatusBadge, Timeline } from '@/components/ui';
import { apiErrorMessage } from '@/lib/http';
import { formatDateTime } from '@/lib/utils';
import { useApproveLeave, useCancelLeave, useLeaveRequest, useRejectLeave } from '../api';
import { CoverageImpact } from './CoverageImpact';
import { dateRange, fmtDays, fmtNum, toneOf } from './shared';

export function LeaveRequestDrawer({ id, onClose }: { id: string | null; onClose: () => void }) {
  const { user } = usePermissions();
  const q = useLeaveRequest(id);
  const approve = useApproveLeave();
  const reject = useRejectLeave();
  const cancel = useCancelLeave();
  const [dialog, setDialog] = useState<'approve' | 'reject' | 'cancel' | null>(null);
  const [raiseOpen, setRaiseOpen] = useState(true);
  const r = q.data;
  const own = r?.employee_id === user?.employee_id;
  const freed = r?.impact.shifts.filter((s) => s.roster_status === 'published').length ?? 0;

  return (
    <Drawer
      open={!!id}
      onClose={onClose}
      title="Leave request"
      width="lg"
      footer={
        r && (
          <>
            {r.can_cancel && (
              <Button variant="outline" icon={<Ban className="h-4 w-4" />} onClick={() => setDialog('cancel')}>
                Cancel leave
              </Button>
            )}
            {r.status === 'pending' && !own && (
              <>
                <Button variant="danger" icon={<XCircle className="h-4 w-4" />} disabled={!r.can_decide} onClick={() => setDialog('reject')}>
                  Reject
                </Button>
                <Button variant="success" icon={<CheckCircle2 className="h-4 w-4" />} disabled={!r.can_decide} onClick={() => setDialog('approve')}>
                  Approve
                </Button>
              </>
            )}
          </>
        )
      }
    >
      {q.isLoading ? (
        <div className="space-y-3">
          <Skeleton className="h-16" />
          <Skeleton className="h-40" />
          <Skeleton className="h-32" />
        </div>
      ) : q.isError ? (
        <ErrorState message={apiErrorMessage(q.error)} onRetry={() => q.refetch()} />
      ) : r ? (
        <div className="space-y-5">
          <div className="flex items-start gap-3">
            <Avatar name={r.employee?.name} size="lg" />
            <div className="min-w-0 flex-1">
              <p className="font-semibold text-ink">{r.employee?.name}</p>
              <p className="text-xs text-ink-muted">
                {r.employee?.employee_code} · {r.employee?.designation} · {r.employee?.department}
              </p>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <StatusBadge status={r.status} />
                <Badge tone={toneOf(r.balance?.color)}>{r.type_name}</Badge>
                {r.half_day && <Badge tone="amber">Half-day ({r.half_day_part})</Badge>}
              </div>
            </div>
          </div>

          {own && r.status === 'pending' && <Alert tone="blue">This is your own request — it must be decided by your approver.</Alert>}
          {!own && r.status === 'pending' && !r.can_decide && <Alert tone="blue">You can view this request, but it is routed to {r.approver?.name ?? 'HR'} for a decision.</Alert>}

          <Card>
            <DescriptionList
              items={[
                { label: 'Dates', value: dateRange(r.start_date, r.end_date) },
                { label: 'Days charged', value: fmtDays(r.days) },
                {
                  label: 'Reason',
                  value: r.reason_masked ? (
                    <span className="inline-flex items-center gap-1 text-ink-muted">
                      <Lock className="h-3 w-3" aria-hidden /> {r.reason}
                    </span>
                  ) : (
                    r.reason
                  ),
                },
                { label: 'Approver', value: r.approver?.name ?? 'HR' },
                {
                  label: 'Attachment',
                  value: r.attachment_name ? (
                    <span className="inline-flex items-center gap-1">
                      <Paperclip className="h-3 w-3" aria-hidden /> {r.attachment_name}
                    </span>
                  ) : (
                    'None'
                  ),
                },
                { label: 'Applied', value: formatDateTime(r.created_at) },
                { label: 'Decision note', value: r.decision_comment, hidden: !r.decision_comment },
              ]}
            />
          </Card>

          {r.balance && (
            <Card>
              <p className="mb-3 text-sm font-semibold text-ink">Applicant balance — {r.balance.type_name}</p>
              <div className="grid grid-cols-4 gap-2 text-center text-xs">
                {[
                  ['Balance', r.balance.balance],
                  ['Pending', r.balance.pending],
                  ['Available', r.balance.available],
                  ['After this', r.status === 'pending' ? r.balance.balance - r.days : r.balance.balance],
                ].map(([l, n]) => (
                  <div key={l as string} className="rounded-lg bg-slate-50 p-2">
                    <p className="text-ink-muted">{l}</p>
                    <p className={Number(n) < 0 ? 'text-lg font-semibold text-red-600' : 'text-lg font-semibold text-ink'}>{r.type_code === 'LWP' ? '—' : fmtNum(Number(n))}</p>
                  </div>
                ))}
              </div>
            </Card>
          )}

          <div>
            <p className="mb-2 text-sm font-semibold text-ink">Rostered shifts &amp; coverage</p>
            <CoverageImpact impact={r.impact} />
            {r.status === 'approved' && (r.roster_impact?.shifts_released.length ?? 0) > 0 && (
              <p className="mt-2 text-xs text-ink-muted">{r.roster_impact!.shifts_released.length} shift(s) were released when this leave was approved.</p>
            )}
          </div>

          <div>
            <p className="mb-2 text-sm font-semibold text-ink">History</p>
            <Timeline items={r.history} />
          </div>
        </div>
      ) : null}

      <ConfirmDialog
        open={dialog === 'approve'}
        onClose={() => setDialog(null)}
        tone="success"
        title="Approve leave?"
        confirmLabel="Approve"
        loading={approve.isPending}
        message={
          r && (
            <div className="space-y-3">
              <p>
                {fmtDays(r.days)} of {r.type_name} will be deducted from {r.employee?.name}'s balance
                {r.impact.shifts.length ? ` and ${r.impact.shifts.length} rostered shift(s) will be released` : ''}.
              </p>
              {r.impact.below_min.length > 0 && <Alert tone="red">This drops {r.impact.below_min.length} shift(s) below minimum coverage.</Alert>}
              {freed > 0 && <Checkbox checked={raiseOpen} onChange={(e) => setRaiseOpen(e.target.checked)} label="Raise open shifts for the freed shifts so eligible staff can volunteer" />}
            </div>
          )
        }
        onConfirm={() => r && approve.mutate({ id: r.id, raise_open_shifts: freed > 0 && raiseOpen }, { onSuccess: () => setDialog(null) })}
      />
      <ConfirmDialog
        open={dialog === 'reject'}
        onClose={() => setDialog(null)}
        tone="danger"
        title="Reject leave?"
        confirmLabel="Reject"
        requireReason
        reasonLabel="Reason for rejection (shared with the employee)"
        loading={reject.isPending}
        onConfirm={(reason) => r && reject.mutate({ id: r.id, reason: reason ?? '' }, { onSuccess: () => setDialog(null) })}
      />
      <ConfirmDialog
        open={dialog === 'cancel'}
        onClose={() => setDialog(null)}
        tone="danger"
        title="Cancel this leave?"
        confirmLabel="Cancel leave"
        requireReason={!own}
        message={
          r?.status === 'approved'
            ? `${fmtDays(r.days)} will be restored to the ${r.type_name} balance and any released roster shifts restored where still free.`
            : 'The pending request will be withdrawn from the approver’s inbox.'
        }
        loading={cancel.isPending}
        onConfirm={(reason) => r && cancel.mutate({ id: r.id, reason }, { onSuccess: () => setDialog(null) })}
      />
    </Drawer>
  );
}
