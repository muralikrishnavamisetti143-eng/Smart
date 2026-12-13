import { useState } from 'react';
import { CalendarClock, Mail, Phone, Plus } from 'lucide-react';
import { usePermissions } from '@/auth/store';
import { Alert, Button, Card, CardHeader, DataTable, EmptyState, ErrorState, Field, Input, Modal, PageHeader, ProgressBar, Skeleton, StatusBadge, Textarea, type Column } from '@/components/ui';
import { apiErrorMessage, http } from '@/lib/http';
import { useApiMutation } from '@/lib/query';
import { daysUntil, formatDate, formatMoney } from '@/lib/utils';
import { QuickActions } from '@/modules/ess/components/QuickActions';
import type { Payment } from '@/modules/platform/api';
import { StateBadge } from '@/modules/platform/components';
import { companyKeys, useAccount, type Account } from '../api';
import { TodayInCompany } from '../components/TodayInCompany';

export default function AccountPage() {
  const { user, can } = usePermissions();
  const isAdmin = can('admin.settings.manage');
  const q = useAccount(isAdmin);
  return (
    <div>
      <PageHeader title="Account Info" subtitle={user?.company?.name} />
      <TodayInCompany className="mb-6" />
      {isAdmin && (q.error ? <ErrorState message={apiErrorMessage(q.error)} onRetry={() => q.refetch()} /> : q.data ? <Subscription a={q.data} /> : <Skeleton className="mb-6 h-64 w-full" />)}
      <QuickActions title="Quick Access" />
    </div>
  );
}

const Row = ({ label, value, strong }: { label: string; value: React.ReactNode; strong?: boolean }) => (
  <div className="flex justify-between gap-4 py-2 text-sm">
    <dt className="text-ink-muted">{label}</dt>
    <dd className={strong ? 'font-semibold' : 'font-medium'}>{value}</dd>
  </div>
);

function Subscription({ a }: { a: Account }) {
  const [ask, setAsk] = useState(false);
  const s = a.subscription;
  const left = daysUntil(s.ends_on);
  const request = a.requests[0];
  const cols: Column<Payment>[] = [
    { key: 'no', header: 'Invoice', cell: (p) => p.invoice_no },
    { key: 'on', header: 'Paid on', cell: (p) => formatDate(p.paid_on) },
    { key: 'for', header: 'Period', cell: (p) => (p.period ? `${formatDate(p.period.from)} to ${formatDate(p.period.to)}` : '—') },
    { key: 'emp', header: 'Employees', align: 'right', cell: (p) => p.employees },
    { key: 'tot', header: 'Total incl. GST', align: 'right', cell: (p) => formatMoney(p.total) },
  ];
  return (
    <div className="mb-6 space-y-4">
      {left !== null && left < 0 && <Alert tone="red" title="Your subscription has ended">Please renew it. Sign-in stops a few days after the end date.</Alert>}
      <div className="grid items-start gap-4 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader
            title="Subscription Overview"
            actions={
              s.employee_limit ? (
                <Button size="sm" icon={<Plus className="h-4 w-4" />} disabled={request?.status === 'open'} onClick={() => setAsk(true)}>
                  Add Employees
                </Button>
              ) : undefined
            }
          />
          <div className="grid gap-x-8 sm:grid-cols-2">
            <dl className="divide-y divide-slate-100">
              <Row label="Plan" value={s.plan_name ?? '—'} />
              <Row label="Subscription type" value={s.billing_cycle === 'yearly' ? 'Yearly' : 'Monthly'} />
              <Row label="Price per employee, per month" value={formatMoney(s.price_per_employee)} />
              <Row label="Status" value={<StateBadge state={a.subscription_state} />} />
            </dl>
            <dl className="divide-y divide-slate-100">
              <Row label="Employees subscribed" value={a.employees.limit ?? 'Unlimited'} />
              <Row label="Employees used" value={a.employees.used} />
              <Row label="Employees available" value={a.employees.available ?? 'Unlimited'} />
              <Row label="Total amount (GST extra)" value={formatMoney(s.amount.net)} strong />
            </dl>
          </div>
          {a.employees.limit !== null && (
            <div className="mt-4">
              <ProgressBar value={a.employees.used} max={a.employees.limit} tone={a.employees.available === 0 ? 'red' : 'blue'} label="Employees used" />
            </div>
          )}
          {request && (
            <p className="mt-4 flex flex-wrap items-center gap-2 text-sm">
              Your request for {request.employee_limit} employees: <StatusBadge status={request.status === 'open' ? 'pending' : request.status} />
              {request.note && <span className="text-ink-muted">{request.note}</span>}
            </p>
          )}
        </Card>
        <Card>
          <CardHeader title={left !== null && left < 0 ? 'Pending Payment' : 'Upcoming Payment'} />
          {s.ends_on ? (
            <>
              <p className="text-2xl font-semibold">{formatMoney(s.amount.total)}</p>
              <p className="text-xs text-ink-muted">Including {Number(s.amount.gst_percent)}% GST</p>
              <p className="mt-3 flex items-center gap-2 text-sm">
                <CalendarClock className="h-4 w-4 text-brand-600" aria-hidden /> Due by {formatDate(s.ends_on)}
                {left !== null && left >= 0 && <span className="text-ink-muted">({left === 0 ? 'today' : `in ${left} ${left === 1 ? 'day' : 'days'}`})</span>}
              </p>
            </>
          ) : (
            <p className="text-sm text-ink-muted">No payment is due.</p>
          )}
          {(a.support.email || a.support.phone) && (
            <div className="mt-5 space-y-1.5 border-t border-slate-100 pt-4 text-sm">
              <p className="text-xs font-medium text-ink-muted">Support</p>
              {a.support.email && (
                <a href={`mailto:${a.support.email}`} className="flex items-center gap-2 hover:underline">
                  <Mail className="h-4 w-4" aria-hidden /> {a.support.email}
                </a>
              )}
              {a.support.phone && (
                <a href={`tel:${a.support.phone}`} className="flex items-center gap-2 hover:underline">
                  <Phone className="h-4 w-4" aria-hidden /> {a.support.phone}
                </a>
              )}
            </div>
          )}
        </Card>
      </div>
      <div>
        <h2 className="mb-2 text-sm font-semibold">Payments</h2>
        <DataTable dense columns={cols} rows={a.payments} rowKey={(p) => p.id} empty={<EmptyState title="No payments yet" />} />
      </div>
      {ask && <RequestSeats a={a} onClose={() => setAsk(false)} />}
    </div>
  );
}

function RequestSeats({ a, onClose }: { a: Account; onClose: () => void }) {
  const limit = a.employees.limit ?? 0;
  const [n, setN] = useState(String(limit + 5));
  const [note, setNote] = useState('');
  const send = useApiMutation(async () => (await http.post('/company/seat-requests', { employee_limit: Number(n), note: note || undefined })).data, { success: 'Request sent', invalidate: [companyKeys.all], onSuccess: onClose });
  return (
    <Modal
      open
      onClose={onClose}
      title="Add employees to your subscription"
      description={`Your current limit is ${limit}. Your provider approves the change, then you can add more employees.`}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button loading={send.isPending} disabled={!(Number(n) > limit)} onClick={() => send.mutate()}>
            Send request
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Field label="New employee limit" required htmlFor="rs-n" error={Number(n) > limit ? undefined : `Enter more than ${limit}`}>
          <Input id="rs-n" type="number" min={limit + 1} value={n} onChange={(e) => setN(e.target.value)} />
        </Field>
        <Field label="Note" htmlFor="rs-note">
          <Textarea id="rs-note" maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} />
        </Field>
      </div>
    </Modal>
  );
}
