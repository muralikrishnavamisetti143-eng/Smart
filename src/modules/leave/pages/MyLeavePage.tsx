import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { CalendarPlus, Gift } from 'lucide-react';
import { Badge, Button, Card, CardHeader, ConfirmDialog, DataTable, EmptyState, ErrorState, Field, Input, Modal, PageHeader, Select, StatusBadge, Tabs, type Column } from '@/components/ui';
import { apiErrorMessage } from '@/lib/http';
import { dayjs, formatDate } from '@/lib/utils';
import { useCancelLeave, useCompOffs, useMyBalances, useMyRequests, useRedeemCompOff } from '../api';
import { ApplyLeaveForm } from '../components/ApplyLeaveForm';
import { BalanceCards } from '../components/BalanceCards';
import { LeaveRequestDrawer } from '../components/LeaveRequestDrawer';
import { TeamCalendarView } from '../components/TeamCalendarView';
import { dateRange, fmtDays } from '../components/shared';
import type { CompOff, LeaveRequest } from '../types';

export default function MyLeavePage() {
  const [params, setParams] = useSearchParams();
  const tab = params.get('tab') ?? 'balances';
  const setTab = (t: string) => setParams({ tab: t }, { replace: true });
  const balances = useMyBalances();

  return (
    <div>
      <PageHeader
        title="My Leave"
        subtitle="Balances, applications and your team's leave calendar"
        actions={
          tab !== 'apply' && (
            <Button icon={<CalendarPlus className="h-4 w-4" />} onClick={() => setTab('apply')}>
              Apply for leave
            </Button>
          )
        }
      />
      <Tabs
        className="mb-5"
        value={tab}
        onChange={setTab}
        tabs={[
          { key: 'balances', label: 'Balances' },
          { key: 'apply', label: 'Apply' },
          { key: 'requests', label: 'My requests' },
          { key: 'calendar', label: 'Team calendar' },
        ]}
      />
      {tab === 'balances' && (
        <div className="space-y-5">
          {balances.isError ? <ErrorState message={apiErrorMessage(balances.error)} onRetry={() => balances.refetch()} /> : <BalanceCards balances={balances.data} loading={balances.isLoading} />}
          <MyCompOffs />
        </div>
      )}
      {tab === 'apply' && <ApplyLeaveForm balances={balances.data} balancesLoading={balances.isLoading} onDone={() => setTab('requests')} />}
      {tab === 'requests' && <MyRequests onApply={() => setTab('apply')} />}
      {tab === 'calendar' && <TeamCalendarView showConcurrency={false} />}
    </div>
  );
}

function MyRequests({ onApply }: { onApply: () => void }) {
  const [status, setStatus] = useState('');
  const q = useMyRequests(status);
  const cancel = useCancelLeave();
  const [target, setTarget] = useState<LeaveRequest | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const cols: Column<LeaveRequest & { can_cancel: boolean }>[] = [
    { key: 'type', header: 'Type', cell: (r) => <span className="font-medium text-ink">{r.type_name}</span> },
    { key: 'dates', header: 'Dates', cell: (r) => dateRange(r.start_date, r.end_date) },
    { key: 'days', header: 'Days', align: 'right', cell: (r) => (r.half_day ? `0.5 (${r.half_day_part} half)` : r.days) },
    { key: 'status', header: 'Status', cell: (r) => <StatusBadge status={r.status} /> },
    { key: 'approver', header: 'Approver', cell: (r) => r.approver?.name ?? 'HR' },
    { key: 'applied', header: 'Applied', cell: (r) => formatDate(r.created_at) },
    {
      key: 'actions',
      header: '',
      align: 'right',
      cell: (r) =>
        r.can_cancel ? (
          <Button
            size="sm"
            variant="outline"
            onClick={(e) => {
              e.stopPropagation();
              setTarget(r);
            }}
          >
            Cancel
          </Button>
        ) : null,
    },
  ];
  return (
    <div>
      <div className="mb-4 flex justify-end">
        <Select
          aria-label="Filter by status"
          className="w-48"
          value={status}
          onChange={(e) => setStatus(e.target.value)}
          placeholder="All statuses"
          options={['pending', 'approved', 'rejected', 'cancelled'].map((s) => ({ value: s, label: s[0]!.toUpperCase() + s.slice(1) }))}
        />
      </div>
      <DataTable
        columns={cols}
        rows={q.data?.items}
        rowKey={(r) => r.id}
        loading={q.isLoading}
        error={q.isError ? apiErrorMessage(q.error) : null}
        onRetry={() => q.refetch()}
        onRowClick={(r) => setOpen(r.id)}
        empty={<EmptyState title="No leave requests yet" description="Your applications and their status will appear here." action={<Button onClick={onApply}>Apply for leave</Button>} />}
      />
      <ConfirmDialog
        open={!!target}
        onClose={() => setTarget(null)}
        tone="danger"
        title="Cancel this leave?"
        confirmLabel="Cancel leave"
        loading={cancel.isPending}
        message={
          target &&
          (target.status === 'approved'
            ? `${fmtDays(target.days)} will be restored to your ${target.type_name} balance and your rostered shifts restored where still free.`
            : 'Your pending request will be withdrawn.')
        }
        onConfirm={() => target && cancel.mutate({ id: target.id }, { onSuccess: () => setTarget(null) })}
      />
      <LeaveRequestDrawer id={open} onClose={() => setOpen(null)} />
    </div>
  );
}

function MyCompOffs() {
  const q = useCompOffs({ mine: true });
  const redeem = useRedeemCompOff();
  const [target, setTarget] = useState<CompOff | null>(null);
  const [date, setDate] = useState('');
  if (q.isLoading || !q.data?.items.length) return null;
  return (
    <Card>
      <CardHeader title="My comp-offs" subtitle="Earned for extra duty / holiday working — redeem before expiry" />
      <ul className="divide-y divide-slate-100">
        {q.data.items.map((c) => (
          <li key={c.id} className="flex flex-wrap items-center justify-between gap-3 py-2.5 text-sm">
            <div className="flex items-center gap-3">
              <Gift className="h-4 w-4 text-amber-600" aria-hidden />
              <div>
                <p className="text-ink">{c.earned_ref}</p>
                <p className="text-xs text-ink-muted">
                  Earned {formatDate(c.earned_on)} · {fmtDays(c.days)} · expires {formatDate(c.expiry)}
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <StatusBadge status={c.status} label={c.status === 'expired' ? 'Lapsed' : undefined} tone={c.status === 'earned' ? 'blue' : undefined} />
              {c.status === 'earned' && (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    setTarget(c);
                    setDate(dayjs().add(1, 'day').format('YYYY-MM-DD'));
                  }}
                >
                  Redeem
                </Button>
              )}
            </div>
          </li>
        ))}
      </ul>
      <Modal
        open={!!target}
        onClose={() => setTarget(null)}
        title="Redeem comp-off"
        description={target ? `${fmtDays(target.days)} — ${target.earned_ref}` : undefined}
        size="sm"
        footer={
          <>
            <Button variant="outline" onClick={() => setTarget(null)}>
              Close
            </Button>
            <Button loading={redeem.isPending} disabled={!date} onClick={() => target && redeem.mutate({ id: target.id, date }, { onSuccess: () => setTarget(null) })}>
              Submit request
            </Button>
          </>
        }
      >
        <Field label="Day off" required hint={target ? `Must be on or before ${formatDate(target.expiry)}. Goes to your approver as a Comp-off leave request.` : undefined}>
          <Input type="date" value={date} max={target?.expiry} min={dayjs().format('YYYY-MM-DD')} onChange={(e) => setDate(e.target.value)} />
        </Field>
        <Badge tone="amber" className="mt-3">
          Balance is credited already; approval deducts it
        </Badge>
      </Modal>
    </Card>
  );
}
