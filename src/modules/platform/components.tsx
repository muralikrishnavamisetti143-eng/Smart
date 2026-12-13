import { useState } from 'react';
import { Button, Checkbox, Field, Input, Modal, Select, StatusBadge } from '@/components/ui';
import { useApiMutation } from '@/lib/query';
import { http } from '@/lib/http';
import { cn, dayjs, formatMoney } from '@/lib/utils';
import { PLATFORM_KEYS, useCompanies, type Company, type ModuleInfo, type Payment, type SubscriptionState } from './api';

export { OneTimeLoginModal } from '@/components/OneTimeLoginModal';

const STATE: Record<SubscriptionState, { label: string; tone: 'green' | 'blue' | 'red' | 'amber' }> = {
  active: { label: 'Active', tone: 'green' },
  trial: { label: 'Trial', tone: 'blue' },
  expired: { label: 'Expired', tone: 'red' },
  suspended: { label: 'Suspended', tone: 'red' },
};
export const StateBadge = ({ state }: { state: SubscriptionState }) => <StatusBadge status={state} {...STATE[state]} />;

export const CYCLES = [
  { value: 'monthly', label: 'Monthly' },
  { value: 'yearly', label: 'Yearly' },
];
export const METHODS = [
  { value: 'bank_transfer', label: 'Bank transfer' },
  { value: 'upi', label: 'UPI' },
  { value: 'cheque', label: 'Cheque' },
  { value: 'card', label: 'Card' },
  { value: 'cash', label: 'Cash' },
];
export const methodLabel = (v: string) => METHODS.find((m) => m.value === v)?.label ?? v;

export function ModulePicker({ modules, value, onChange }: { modules?: ModuleInfo[]; value: string[]; onChange: (v: string[]) => void }) {
  return (
    <div className="grid gap-2 sm:grid-cols-2">
      {modules?.map((m) => {
        const on = m.always_on || value.includes(m.key);
        return (
          <div key={m.key} className={cn('rounded-lg border p-3', on ? 'border-brand-300 bg-brand-50/50' : 'border-slate-200')}>
            <Checkbox checked={on} disabled={m.always_on} onChange={(e) => onChange(e.target.checked ? [...value, m.key] : value.filter((k) => k !== m.key))} label={<span className="font-medium text-ink">{m.name}</span>} />
            <p className="mt-1 pl-6 text-xs text-ink-muted">{m.always_on ? 'Always included' : m.description}</p>
          </div>
        );
      })}
    </div>
  );
}

export function RecordPaymentModal({ open, company, onClose }: { open: boolean; company?: Company; onClose: () => void }) {
  const companies = useCompanies();
  const today = dayjs().format('YYYY-MM-DD');
  const [f, setF] = useState({ company_id: company?.id ?? '', paid_on: today, method: 'bank_transfer', reference: '', extend: true });
  const save = useApiMutation<void, Payment>(async () => (await http.post('/platform/payments', f)).data, {
    success: 'Payment recorded',
    invalidate: PLATFORM_KEYS,
    onSuccess: () => {
      setF((x) => ({ ...x, reference: '' }));
      onClose();
    },
  });
  const chosen = company ?? companies.data?.find((c) => c.id === f.company_id);
  const a = chosen?.subscription.amount;
  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Record a payment"
      description="For money already received. No card or account is charged here."
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button loading={save.isPending} disabled={!f.company_id || f.reference.trim().length < 2 || !f.paid_on} onClick={() => save.mutate()}>
            Record payment
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        {!company && (
          <Field label="Company" required htmlFor="pay-co">
            <Select id="pay-co" placeholder="Select company" value={f.company_id} onChange={(e) => setF({ ...f, company_id: e.target.value })} options={(companies.data ?? []).map((c) => ({ value: c.id, label: c.name }))} />
          </Field>
        )}
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Received on" required htmlFor="pay-on">
            <Input id="pay-on" type="date" max={today} value={f.paid_on} onChange={(e) => setF({ ...f, paid_on: e.target.value })} />
          </Field>
          <Field label="Method" required htmlFor="pay-m">
            <Select id="pay-m" value={f.method} onChange={(e) => setF({ ...f, method: e.target.value })} options={METHODS} />
          </Field>
        </div>
        <Field label="Reference" required hint="Transaction or cheque number" htmlFor="pay-ref">
          <Input id="pay-ref" value={f.reference} onChange={(e) => setF({ ...f, reference: e.target.value })} />
        </Field>
        <Checkbox checked={f.extend} onChange={(e) => setF({ ...f, extend: e.target.checked })} label={`Extend the subscription by one ${chosen?.subscription.billing_cycle === 'yearly' ? 'year' : 'month'}`} />
        {a && (
          <p className="rounded-lg bg-slate-50 px-3 py-2 text-sm">
            {chosen!.subscription.employee_limit ?? 0} employees × {formatMoney(chosen!.subscription.price_per_employee)}: {formatMoney(a.net)} + GST {formatMoney(a.gst)} = <strong>{formatMoney(a.total)}</strong>
          </p>
        )}
      </div>
    </Modal>
  );
}

