import { useState } from 'react';
import { Pencil, Plus } from 'lucide-react';
import { Badge, Button, Card, Checkbox, ErrorState, Field, FormGrid, Input, Modal, PageHeader, Select, Skeleton, Textarea } from '@/components/ui';
import { apiErrorMessage, http } from '@/lib/http';
import { useApiMutation } from '@/lib/query';
import { formatMoney } from '@/lib/utils';
import { PLATFORM_KEYS, useModuleCatalogue, usePlans, type Plan } from '../api';
import { CYCLES, ModulePicker } from '../components';

export default function PlansPage() {
  const q = usePlans();
  const cat = useModuleCatalogue();
  const [edit, setEdit] = useState<Plan | 'new' | null>(null);
  const name = (k: string) => cat.data?.find((m) => m.key === k)?.name ?? k;
  return (
    <div>
      <PageHeader
        title="Plans"
        subtitle="What companies can subscribe to. Changing a plan does not change companies that already have it."
        actions={
          <Button icon={<Plus className="h-4 w-4" />} onClick={() => setEdit('new')}>
            New plan
          </Button>
        }
      />
      {q.error ? (
        <Card>
          <ErrorState message={apiErrorMessage(q.error)} onRetry={() => q.refetch()} />
        </Card>
      ) : !q.data ? (
        <Skeleton className="h-64 w-full" />
      ) : (
        <div className="grid gap-4 lg:grid-cols-3">
          {q.data.map((p) => (
            <Card key={p.id} className="flex flex-col">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <h2 className="text-base font-semibold">{p.name}</h2>
                  <p className="text-sm text-ink-muted">{p.description}</p>
                </div>
                {!p.active && <Badge>Not offered</Badge>}
              </div>
              <p className="mt-4 text-2xl font-semibold">{formatMoney(p.price_per_employee)}</p>
              <p className="text-xs text-ink-muted">
                per employee, per month, billed {p.billing_cycle}. Up to {p.employee_limit} employees.
              </p>
              <div className="mt-4 flex flex-1 flex-wrap content-start gap-1.5">
                {p.modules.map((m) => (
                  <Badge key={m}>{name(m)}</Badge>
                ))}
              </div>
              <div className="mt-4 flex items-center justify-between border-t border-slate-100 pt-3 text-sm">
                <span className="text-ink-muted">
                  {p.company_count} {p.company_count === 1 ? 'company' : 'companies'}
                </span>
                <Button size="sm" variant="outline" icon={<Pencil className="h-3.5 w-3.5" />} onClick={() => setEdit(p)}>
                  Edit
                </Button>
              </div>
            </Card>
          ))}
        </div>
      )}
      {edit && <PlanModal plan={edit === 'new' ? undefined : edit} onClose={() => setEdit(null)} />}
    </div>
  );
}

function PlanModal({ plan, onClose }: { plan?: Plan; onClose: () => void }) {
  const cat = useModuleCatalogue();
  const [f, setF] = useState({
    name: plan?.name ?? '',
    description: plan?.description ?? '',
    price_per_employee: plan?.price_per_employee ?? '',
    billing_cycle: plan?.billing_cycle ?? 'monthly',
    employee_limit: String(plan?.employee_limit ?? 50),
    modules: plan?.modules ?? [],
    active: plan?.active ?? true,
  });
  const save = useApiMutation(
    async () => {
      const { active, ...rest } = f;
      const body = { ...rest, employee_limit: Number(f.employee_limit) };
      return plan ? (await http.patch(`/platform/plans/${plan.id}`, { ...body, active, version: plan.version })).data : (await http.post('/platform/plans', body)).data;
    },
    { success: 'Plan saved', invalidate: PLATFORM_KEYS, onSuccess: onClose },
  );
  const valid = f.name.trim().length > 1 && /^\d+(\.\d{1,2})?$/.test(f.price_per_employee) && Number(f.employee_limit) > 0;
  return (
    <Modal
      open
      size="lg"
      onClose={onClose}
      title={plan ? `Edit ${plan.name}` : 'New plan'}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button disabled={!valid} loading={save.isPending} onClick={() => save.mutate()}>
            Save plan
          </Button>
        </>
      }
    >
      <FormGrid>
        <Field label="Name" required htmlFor="pl-name">
          <Input id="pl-name" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
        </Field>
        <Field label="Price per employee, per month" required htmlFor="pl-price">
          <Input id="pl-price" inputMode="decimal" value={f.price_per_employee} onChange={(e) => setF({ ...f, price_per_employee: e.target.value })} />
        </Field>
        <Field label="Billing" htmlFor="pl-cycle">
          <Select id="pl-cycle" value={f.billing_cycle} onChange={(e) => setF({ ...f, billing_cycle: e.target.value as 'monthly' | 'yearly' })} options={CYCLES} />
        </Field>
        <Field label="Employee limit" required htmlFor="pl-limit">
          <Input id="pl-limit" type="number" min={1} value={f.employee_limit} onChange={(e) => setF({ ...f, employee_limit: e.target.value })} />
        </Field>
        <Field label="Description" className="sm:col-span-2" htmlFor="pl-desc">
          <Textarea id="pl-desc" rows={2} value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} />
        </Field>
      </FormGrid>
      <h3 className="mb-2 mt-5 text-sm font-semibold">Modules</h3>
      <ModulePicker modules={cat.data} value={f.modules} onChange={(modules) => setF({ ...f, modules })} />
      {plan && <Checkbox className="mt-4" checked={f.active} onChange={(e) => setF({ ...f, active: e.target.checked })} label="Offer this plan to companies" />}
    </Modal>
  );
}
