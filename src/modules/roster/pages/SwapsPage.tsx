import { useState } from 'react';
import { ArrowLeftRight, CheckCircle2, XCircle } from 'lucide-react';
import { Alert, Avatar, Badge, Button, ConfirmDialog, DataTable, EmptyState, PageHeader, StatusBadge, Tabs, Timeline, Drawer, DescriptionList, type Column } from '@/components/ui';
import { usePermissions } from '@/auth/store';
import { apiErrorMessage } from '@/lib/http';
import { dayjs, fromNow } from '@/lib/utils';
import { useShifts, useSwapAction, useSwaps, type SwapView } from '../api';
import { RosterTabs, RULE_LABELS, ShiftChip } from '../components/ShiftBits';

const STATUS_LABEL: Record<string, string> = { requested: 'Awaiting colleague', accepted: 'Awaiting approval' };

export function SwapsPage() {
  const { can, user } = usePermissions();
  const [status, setStatus] = useState('open');
  const q = useSwaps('manage', status === 'all' ? undefined : status);
  const shifts = useShifts();
  const act = useSwapAction();
  const [view, setView] = useState<SwapView | null>(null);
  const [confirm, setConfirm] = useState<{ swap: SwapView; action: 'approve' | 'reject' } | null>(null);
  const shiftBy = (c: string) => shifts.data?.find((s) => s.code === c);
  const isMine = (s: SwapView) => s.from_emp === user?.employee_id || s.to_emp === user?.employee_id;

  const cols: Column<SwapView>[] = [
    {
      key: 'who',
      header: 'Swap',
      cell: (s) => (
        <div className="flex items-center gap-2">
          <Avatar name={s.from_employee?.name} size="sm" />
          <span className="font-medium text-ink">{s.from_employee?.name}</span>
          <ArrowLeftRight className="h-3.5 w-3.5 text-ink-muted" aria-label="swaps with" />
          <Avatar name={s.to_employee?.name} size="sm" />
          <span className="font-medium text-ink">{s.to_employee?.name}</span>
        </div>
      ),
    },
    {
      key: 'shifts',
      header: 'Shifts',
      cell: (s) => (
        <div className="flex flex-wrap items-center gap-1 text-xs">
          <ShiftChip shift={shiftBy(s.from_shift)} code={s.from_shift} compact /> {dayjs(s.from_date).format('ddd DD MMM')}
          <ArrowLeftRight className="mx-1 h-3 w-3" aria-hidden />
          <ShiftChip shift={shiftBy(s.to_shift)} code={s.to_shift} compact /> {dayjs(s.to_date).format('ddd DD MMM')}
        </div>
      ),
    },
    { key: 'dep', header: 'Department', cell: (s) => s.department_name },
    {
      key: 'check',
      header: 'Re-validation',
      cell: (s) =>
        ['requested', 'accepted'].includes(s.status) ? (
          s.validation.length ? (
            <Badge tone="red" icon={<XCircle className="h-3 w-3" />}>
              <span title={s.validation.map((v) => v.message).join('\n')}>{RULE_LABELS[s.validation[0]!.code] ?? s.validation[0]!.code}</span>
            </Badge>
          ) : (
            <Badge tone="green" icon={<CheckCircle2 className="h-3 w-3" />}>
              Rules pass
            </Badge>
          )
        ) : (
          '—'
        ),
    },
    { key: 'status', header: 'Status', cell: (s) => <StatusBadge status={s.status} label={STATUS_LABEL[s.status]} /> },
    { key: 'age', header: 'Requested', cell: (s) => fromNow(s.created_at) },
    {
      key: 'act',
      header: '',
      align: 'right',
      cell: (s) =>
        s.status === 'accepted' && can('roster.swap.approve') ? (
          <div className="flex justify-end gap-1" onClick={(e) => e.stopPropagation()}>
            <Button
              size="sm"
              variant="success"
              disabled={!s.can_decide || s.validation.length > 0}
              title={isMine(s) ? 'You cannot approve a swap you are part of' : !s.can_decide ? 'Routed to another approver' : s.validation.length ? 'Swap breaks a rule — reject it' : undefined}
              onClick={() => setConfirm({ swap: s, action: 'approve' })}
            >
              Approve
            </Button>
            <Button size="sm" variant="outline" disabled={!s.can_decide} onClick={() => setConfirm({ swap: s, action: 'reject' })}>
              Reject
            </Button>
          </div>
        ) : null,
    },
  ];

  return (
    <div>
      <PageHeader title="Shift swaps" subtitle="Requested by staff → accepted by the colleague → approved here. Coverage and rest are re-checked on approval." />
      <RosterTabs />
      <Tabs
        className="mb-4"
        value={status}
        onChange={setStatus}
        tabs={[
          { key: 'open', label: 'Open' },
          { key: 'approved', label: 'Approved' },
          { key: 'rejected', label: 'Rejected' },
          { key: 'all', label: 'All' },
        ]}
      />
      <DataTable
        columns={cols}
        rows={q.data}
        rowKey={(s) => s.id}
        loading={q.isLoading}
        error={q.isError ? apiErrorMessage(q.error) : null}
        onRetry={() => q.refetch()}
        onRowClick={setView}
        empty={<EmptyState title="No swap requests" description="Swap requests from your department will appear here." icon={ArrowLeftRight} />}
      />
      <Drawer open={!!view} onClose={() => setView(null)} title="Swap request">
        {view && (
          <div className="space-y-5">
            <DescriptionList
              cols={1}
              items={[
                { label: 'Requested by', value: `${view.from_employee?.name} — ${view.from_shift} on ${dayjs(view.from_date).format('ddd DD MMM')}` },
                { label: 'Swap with', value: `${view.to_employee?.name} — ${view.to_shift} on ${dayjs(view.to_date).format('ddd DD MMM')}` },
                { label: 'Reason', value: view.reason || '—' },
                { label: 'Status', value: <StatusBadge status={view.status} label={STATUS_LABEL[view.status]} /> },
                { label: 'Decision note', value: view.decision_comment, hidden: !view.decision_comment },
              ]}
            />
            {view.validation.length > 0 && (
              <Alert tone="red" title="Would break roster rules">
                <ul className="list-disc pl-4">
                  {view.validation.map((v, i) => (
                    <li key={i}>{v.message}</li>
                  ))}
                </ul>
              </Alert>
            )}
            <Timeline items={view.history.map((h, i) => ({ id: String(i), title: `${h.actor} ${h.action}`, meta: fromNow(h.at), body: h.note, tone: h.action === 'approved' ? 'green' : h.action === 'rejected' || h.action === 'declined' ? 'red' : undefined }))} />
          </div>
        )}
      </Drawer>
      <ConfirmDialog
        open={!!confirm}
        onClose={() => setConfirm(null)}
        loading={act.isPending}
        tone={confirm?.action === 'approve' ? 'success' : 'danger'}
        requireReason={confirm?.action === 'reject'}
        title={confirm?.action === 'approve' ? 'Approve shift swap?' : 'Reject shift swap?'}
        message={
          confirm && (
            <p>
              {confirm.swap.from_employee?.name} ({confirm.swap.from_shift} {dayjs(confirm.swap.from_date).format('DD MMM')}) ↔ {confirm.swap.to_employee?.name} ({confirm.swap.to_shift} {dayjs(confirm.swap.to_date).format('DD MMM')}).
              {confirm.action === 'approve' && ' Both rosters update immediately and both employees are notified.'}
            </p>
          )
        }
        confirmLabel={confirm?.action === 'approve' ? 'Approve' : 'Reject'}
        onConfirm={(reason) => confirm && act.mutate({ id: confirm.swap.id, action: confirm.action, reason, comment: reason }, { onSuccess: () => setConfirm(null) })}
      />
    </div>
  );
}
