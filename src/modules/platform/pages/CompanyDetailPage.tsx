import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { Ban, KeyRound, Play, Plus } from 'lucide-react';
import { Alert, Button, Card, CardHeader, ConfirmDialog, DataTable, DescriptionList, EmptyState, ErrorState, Field, Input, Modal, PageHeader, ProgressBar, Select, Skeleton, Tabs, Timeline, type Column } from '@/components/ui';
import { apiErrorMessage, http } from '@/lib/http';
import { useApiMutation } from '@/lib/query';
import { formatDate, formatDateTime, formatMoney } from '@/lib/utils';
import { PLATFORM_KEYS, useCompany, useModuleCatalogue, usePlans, type Company, type CompanyDetail, type OneTimeLogin, type Payment } from '../api';
import { actionLabel } from '../labels';
import { CYCLES, methodLabel, ModulePicker, OneTimeLoginModal, RecordPaymentModal, StateBadge } from '../components';

export default function CompanyDetailPage() {
  const { id = '' } = useParams();
  const q = useCompany(id);
  const [tab, setTab] = useState('overview');
  const [dialog, setDialog] = useState<'suspend' | 'reset' | 'pay' | 'sub' | null>(null);
  const [login, setLogin] = useState<OneTimeLogin | null>(null);
  const close = () => setDialog(null);
  const opts = { invalidate: PLATFORM_KEYS, onSuccess: close };
  const suspend = useApiMutation(async (reason: string) => (await http.post(`/platform/companies/${id}/suspend`, { reason })).data, { ...opts, success: 'Company suspended' });
  const activate = useApiMutation(async () => (await http.post(`/platform/companies/${id}/activate`)).data, { ...opts, success: 'Company active again' });
  const reset = useApiMutation<void, OneTimeLogin>(async () => (await http.post(`/platform/companies/${id}/reset-admin-password`)).data, {
    invalidate: PLATFORM_KEYS,
    onSuccess: (r) => {
      close();
      setLogin(r);
    },
  });
  const c = q.data;
  if (q.error)
    return (
      <Card>
        <ErrorState message={apiErrorMessage(q.error)} onRetry={() => q.refetch()} />
      </Card>
    );
  if (!c) return <Skeleton className="h-96 w-full" />;
  const a = c.contact.address;
  return (
    <div>
      <PageHeader
        breadcrumbs={
          <Link to="/platform/companies" className="hover:underline">
            Company Management
          </Link>
        }
        title={
          <span className="flex items-center gap-3">
            {c.name} <StateBadge state={c.subscription_state} />
          </span>
        }
        subtitle={`Code: ${c.code}`}
        actions={
          <>
            <Button variant="outline" icon={<KeyRound className="h-4 w-4" />} onClick={() => setDialog('reset')}>
              Reset admin password
            </Button>
            {c.status === 'suspended' ? (
              <Button variant="success" icon={<Play className="h-4 w-4" />} loading={activate.isPending} onClick={() => activate.mutate()}>
                Activate
              </Button>
            ) : (
              <Button variant="danger" icon={<Ban className="h-4 w-4" />} onClick={() => setDialog('suspend')}>
                Suspend
              </Button>
            )}
          </>
        }
      />
      {c.status === 'suspended' && (
        <Alert tone="red" className="mb-4">
          Nobody from this company can sign in. Its data is kept.
        </Alert>
      )}
      <Tabs
        className="mb-4"
        value={tab}
        onChange={setTab}
        tabs={[
          { key: 'overview', label: 'Overview' },
          { key: 'modules', label: 'Modules' },
          { key: 'payments', label: 'Payments', count: c.payments.length },
          { key: 'history', label: 'Activity' },
        ]}
      />
      {tab === 'overview' && (
        <div className="grid gap-4 lg:grid-cols-2">
          <Card>
            <CardHeader
              title="Subscription"
              actions={
                <Button size="sm" variant="outline" onClick={() => setDialog('sub')}>
                  Change
                </Button>
              }
            />
            <DescriptionList
              items={[
                { label: 'Plan', value: c.subscription.plan_name },
                { label: 'Billing', value: c.subscription.billing_cycle === 'yearly' ? 'Yearly' : 'Monthly' },
                { label: 'Price per employee, per month', value: formatMoney(c.subscription.price_per_employee) },
                { label: 'Started / ends', value: `${formatDate(c.subscription.starts_on)} / ${formatDate(c.subscription.ends_on)}` },
                { label: 'Amount per billing period', value: formatMoney(c.subscription.amount.net) },
                { label: `With ${Number(c.subscription.amount.gst_percent)}% GST`, value: <strong>{formatMoney(c.subscription.amount.total)}</strong> },
              ]}
            />
            <div className="mt-5">
              <p className="mb-1 flex justify-between text-sm">
                <span>Employees</span>
                <span className="font-medium">
                  {c.employees.used} of {c.employees.limit ?? 'unlimited'}
                </span>
              </p>
              {c.employees.limit !== null && <ProgressBar value={c.employees.used} max={c.employees.limit} tone={c.employees.available === 0 ? 'red' : 'blue'} label="Employees used" />}
            </div>
          </Card>
          <Card>
            <CardHeader title="Contact" />
            <DescriptionList
              items={[
                { label: 'Company admin', value: c.contact.name },
                { label: 'Login e-mail', value: c.admin_email },
                { label: 'Phone', value: c.contact.phone },
                { label: 'Customer since', value: formatDate(c.created_at) },
                { label: 'Address', value: a ? [a.line1, a.city, a.state, a.postal_code].filter(Boolean).join(', ') : undefined },
              ]}
            />
          </Card>
        </div>
      )}
      {tab === 'modules' && <ModulesTab key={c.version} company={c} />}
      {tab === 'payments' && (
        <>
          <div className="mb-3 flex justify-end">
            <Button icon={<Plus className="h-4 w-4" />} onClick={() => setDialog('pay')}>
              Record payment
            </Button>
          </div>
          <PaymentsTable rows={c.payments} />
        </>
      )}
      {tab === 'history' && (
        <Card>
          <Timeline items={c.history.map((h) => ({ id: h.id, title: actionLabel(h.action), meta: `${h.actor ?? 'System'}, ${formatDateTime(h.at)}`, body: typeof h.details.reason === 'string' ? h.details.reason : undefined }))} />
        </Card>
      )}

      <ConfirmDialog open={dialog === 'suspend'} onClose={close} tone="danger" requireReason title={`Suspend ${c.name}?`} message="Everybody in this company is signed out at once and cannot sign in until you activate it again. No data is deleted." confirmLabel="Suspend company" loading={suspend.isPending} onConfirm={(r) => suspend.mutate(r!)} />
      <ConfirmDialog open={dialog === 'reset'} onClose={close} title="Reset the administrator's password?" message={`${c.admin_email} is signed out everywhere and gets a new one-time password.`} confirmLabel="Reset password" loading={reset.isPending} onConfirm={() => reset.mutate()} />
      {dialog === 'pay' && <RecordPaymentModal open company={c} onClose={close} />}
      {dialog === 'sub' && <SubscriptionModal company={c} onClose={close} />}
      <OneTimeLoginModal login={login} title="New one-time password" onClose={() => setLogin(null)} />
    </div>
  );
}

function PaymentsTable({ rows }: { rows: Payment[] }) {
  const cols: Column<Payment>[] = [
    { key: 'no', header: 'Invoice', cell: (p) => p.invoice_no },
    { key: 'on', header: 'Received', cell: (p) => formatDate(p.paid_on) },
    { key: 'for', header: 'Period', cell: (p) => (p.period ? `${formatDate(p.period.from)} to ${formatDate(p.period.to)}` : '—') },
    { key: 'how', header: 'Method', cell: (p) => `${methodLabel(p.method)}, ${p.reference}` },
    { key: 'net', header: 'Amount', align: 'right', cell: (p) => formatMoney(p.net) },
    { key: 'gst', header: 'GST', align: 'right', cell: (p) => formatMoney(p.gst) },
    { key: 'tot', header: 'Total', align: 'right', cell: (p) => <strong>{formatMoney(p.total)}</strong> },
  ];
  return <DataTable columns={cols} rows={rows} rowKey={(p) => p.id} empty={<EmptyState title="No payments recorded" />} />;
}

function ModulesTab({ company }: { company: CompanyDetail }) {
  const cat = useModuleCatalogue();
  const [value, setValue] = useState(company.modules);
  const save = useApiMutation(async () => (await http.patch(`/platform/companies/${company.id}`, { modules: value, version: company.version })).data, { success: 'Modules updated', invalidate: PLATFORM_KEYS });
  const dirty = [...value].sort().join() !== [...company.modules].sort().join();
  return (
    <Card>
      <CardHeader
        title="Modules in this subscription"
        subtitle="The company administrator can switch these off or limit them by role, but cannot add others."
        actions={
          <Button disabled={!dirty} loading={save.isPending} onClick={() => save.mutate()}>
            Save modules
          </Button>
        }
      />
      <ModulePicker modules={cat.data} value={value} onChange={setValue} />
    </Card>
  );
}

function SubscriptionModal({ company, onClose }: { company: Company; onClose: () => void }) {
  const plans = usePlans();
  const s = company.subscription;
  const [f, setF] = useState({ plan_id: s.plan_id ?? '', employee_limit: String(s.employee_limit ?? ''), price_per_employee: s.price_per_employee ?? '', billing_cycle: s.billing_cycle ?? 'monthly', ends_on: s.ends_on ?? '' });
  const save = useApiMutation(
    async () =>
      (
        await http.put(`/platform/companies/${company.id}/subscription`, {
          plan_id: f.plan_id || undefined,
          employee_limit: f.employee_limit ? Number(f.employee_limit) : undefined,
          price_per_employee: f.price_per_employee || undefined,
          billing_cycle: f.billing_cycle,
          ends_on: f.ends_on || undefined,
        })
      ).data,
    { success: 'Subscription updated', invalidate: PLATFORM_KEYS, onSuccess: onClose },
  );
  const choose = (id: string) => {
    const p = plans.data?.find((x) => x.id === id);
    if (p) setF((x) => ({ ...x, plan_id: id, employee_limit: String(Math.max(p.employee_limit, company.employees.used)), price_per_employee: p.price_per_employee, billing_cycle: p.billing_cycle }));
  };
  return (
    <Modal
      open
      onClose={onClose}
      title="Change subscription"
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button loading={save.isPending} onClick={() => save.mutate()}>
            Save
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Field label="Plan" hint="Choosing another plan also replaces the company's modules." htmlFor="sub-plan">
          <Select id="sub-plan" placeholder="Select plan" value={f.plan_id} onChange={(e) => choose(e.target.value)} options={(plans.data ?? []).filter((p) => p.active || p.id === s.plan_id).map((p) => ({ value: p.id, label: p.name }))} />
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Employee limit" hint={`${company.employees.used} in use`} htmlFor="sub-lim">
            <Input id="sub-lim" type="number" min={Math.max(1, company.employees.used)} value={f.employee_limit} onChange={(e) => setF({ ...f, employee_limit: e.target.value })} />
          </Field>
          <Field label="Price per employee, per month" htmlFor="sub-price">
            <Input id="sub-price" inputMode="decimal" value={f.price_per_employee} onChange={(e) => setF({ ...f, price_per_employee: e.target.value })} />
          </Field>
          <Field label="Billing" htmlFor="sub-cycle">
            <Select id="sub-cycle" value={f.billing_cycle} onChange={(e) => setF({ ...f, billing_cycle: e.target.value as 'monthly' | 'yearly' })} options={CYCLES} />
          </Field>
          <Field label="Ends on" htmlFor="sub-end">
            <Input id="sub-end" type="date" value={f.ends_on} onChange={(e) => setF({ ...f, ends_on: e.target.value })} />
          </Field>
        </div>
      </div>
    </Modal>
  );
}
