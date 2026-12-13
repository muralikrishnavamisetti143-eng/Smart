import { useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Plus } from 'lucide-react';
import { Button, Checkbox, DataTable, EmptyState, Field, FilterBar, FormGrid, Input, Modal, PageHeader, SearchInput, Select, type Column } from '@/components/ui';
import { apiErrorMessage, http } from '@/lib/http';
import { useApiMutation } from '@/lib/query';
import { formatDate, formatMoney } from '@/lib/utils';
import { PLATFORM_KEYS, useCompanies, usePlans, usePlatformSettings, type Company, type OneTimeLogin } from '../api';
import { OneTimeLoginModal, StateBadge } from '../components';

const EMPTY = { name: '', code: '', admin_name: '', admin_email: '', contact_phone: '', line1: '', city: '', state: '', postal_code: '', plan_id: '', employee_limit: '', trial: true };
const codeFrom = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^[^a-z]+|-+$/g, '').slice(0, 30);

export default function CompaniesPage() {
  const [sp, setSp] = useSearchParams();
  const navigate = useNavigate();
  const [q, setQ] = useState('');
  const [status, setStatus] = useState('');
  const [login, setLogin] = useState<OneTimeLogin | null>(null);
  const list = useCompanies(q, status);
  const columns: Column<Company>[] = [
    {
      key: 'name',
      header: 'Company',
      cell: (c) => (
        <div>
          <p className="font-medium text-ink">{c.name}</p>
          <p className="text-xs text-ink-muted">{c.code}</p>
        </div>
      ),
    },
    { key: 'admin', header: 'Company admin', cell: (c) => c.admin_email ?? '—' },
    { key: 'plan', header: 'Plan', cell: (c) => c.subscription.plan_name ?? '—' },
    { key: 'emp', header: 'Employees', cell: (c) => `${c.employees.used} / ${c.employees.limit ?? 'unlimited'}` },
    { key: 'amt', header: 'Billing', align: 'right', cell: (c) => `${formatMoney(c.subscription.amount.total)} ${c.subscription.billing_cycle ?? ''}` },
    { key: 'ends', header: 'Ends on', cell: (c) => formatDate(c.subscription.ends_on) },
    { key: 'state', header: 'Status', cell: (c) => <StateBadge state={c.subscription_state} /> },
  ];
  return (
    <div>
      <PageHeader
        title="Company Management"
        subtitle="Each company has its own separate data, administrator and rules."
        actions={
          <Button icon={<Plus className="h-4 w-4" />} onClick={() => setSp({ new: '1' })}>
            New company
          </Button>
        }
      />
      <FilterBar>
        <SearchInput value={q} onChange={setQ} placeholder="Search company, code or admin" className="w-72" />
        <Select aria-label="Status" placeholder="All statuses" value={status} onChange={(e) => setStatus(e.target.value)} options={['active', 'trial', 'expired', 'suspended'].map((v) => ({ value: v, label: v[0]!.toUpperCase() + v.slice(1) }))} />
      </FilterBar>
      <DataTable
        columns={columns}
        rows={list.data}
        rowKey={(c) => c.id}
        loading={list.isLoading}
        error={list.error ? apiErrorMessage(list.error) : null}
        onRetry={() => list.refetch()}
        onRowClick={(c) => navigate(`/platform/companies/${c.id}`)}
        empty={<EmptyState title="No companies found" />}
      />
      {sp.get('new') && (
        <CreateCompany
          onClose={() => setSp({})}
          onCreated={(l) => {
            setSp({});
            setLogin(l);
          }}
        />
      )}
      <OneTimeLoginModal login={login} title="Company created" onClose={() => setLogin(null)} />
    </div>
  );
}

function CreateCompany({ onClose, onCreated }: { onClose: () => void; onCreated: (l: OneTimeLogin) => void }) {
  const plans = usePlans();
  const cfg = usePlatformSettings();
  const [f, setF] = useState(EMPTY);
  const [codeTouched, setCodeTouched] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const set = (k: keyof typeof EMPTY) => (e: { target: { value: string } }) => setF((x) => ({ ...x, [k]: e.target.value }));
  const plan = plans.data?.find((p) => p.id === f.plan_id);
  const create = useApiMutation<void, { company: Company; admin_login: OneTimeLogin }>(
    async () => {
      const { line1, city, state, postal_code, employee_limit, contact_phone, ...rest } = f;
      const body = { ...rest, contact_phone: contact_phone || undefined, employee_limit: employee_limit ? Number(employee_limit) : undefined, address: { line1, city, state: state || undefined, postal_code: postal_code || undefined } };
      try {
        // A new database with roles and starter setup is created: allow more time than a normal request.
        return (await http.post('/platform/companies', body, { timeout: 120_000 })).data;
      } catch (e) {
        setErrors((e as { response?: { data?: { error?: { field_errors?: Record<string, string> } } } }).response?.data?.error?.field_errors ?? {});
        throw e;
      }
    },
    { success: 'Company created', invalidate: PLATFORM_KEYS, onSuccess: (r) => onCreated(r.admin_login) },
  );
  const ok = f.name.trim().length > 1 && f.code.length > 1 && f.admin_name.trim().length > 1 && /.+@.+\..+/.test(f.admin_email) && f.line1.trim().length > 1 && f.city.trim().length > 1 && f.plan_id;
  const err = (k: string) => errors[k] ?? errors[`address.${k}`];
  const input = (k: keyof typeof EMPTY, label: string, required = false, extra: object = {}) => (
    <Field label={label} required={required} error={err(k)} htmlFor={`co-${k}`}>
      <Input id={`co-${k}`} value={String(f[k])} onChange={set(k)} invalid={!!err(k)} {...extra} />
    </Field>
  );
  return (
    <Modal
      open
      size="lg"
      onClose={onClose}
      title="New company"
      description="Creates the company with its own data, standard roles, departments, leave types and shifts."
      footer={
        <>
          <Button variant="outline" onClick={onClose} disabled={create.isPending}>
            Cancel
          </Button>
          <Button loading={create.isPending} disabled={!ok} onClick={() => create.mutate()}>
            Create company
          </Button>
        </>
      }
    >
      <div className="space-y-6">
        <FormGrid>
          <Field label="Company name" required error={err('name')} htmlFor="co-name">
            <Input id="co-name" value={f.name} onChange={(e) => setF((x) => ({ ...x, name: e.target.value, code: codeTouched ? x.code : codeFrom(e.target.value) }))} />
          </Field>
          <Field label="Company code" required error={err('code')} hint="Used in job page links; cannot be changed later" htmlFor="co-code">
            <Input
              id="co-code"
              value={f.code}
              onChange={(e) => {
                setCodeTouched(true);
                setF((x) => ({ ...x, code: e.target.value.toLowerCase() }));
              }}
            />
          </Field>
          {input('line1', 'Address', true)}
          {input('city', 'City', true)}
          {input('state', 'State')}
          {input('postal_code', 'PIN code')}
        </FormGrid>
        <div>
          <h3 className="mb-3 text-sm font-semibold">Company administrator</h3>
          <FormGrid>
            {input('admin_name', 'Name', true)}
            {input('admin_email', 'E-mail (login)', true, { type: 'email' })}
            {input('contact_phone', 'Phone')}
          </FormGrid>
        </div>
        <div>
          <h3 className="mb-3 text-sm font-semibold">Subscription</h3>
          <FormGrid>
            <Field label="Plan" required htmlFor="co-plan" hint={plan ? `${formatMoney(plan.price_per_employee)} per employee, per month. ${plan.description ?? ''}` : undefined}>
              <Select id="co-plan" placeholder="Select plan" value={f.plan_id} onChange={set('plan_id')} options={(plans.data ?? []).filter((p) => p.active).map((p) => ({ value: p.id, label: p.name }))} />
            </Field>
            {input('employee_limit', 'Number of employees', false, { type: 'number', min: 1, placeholder: plan ? `${plan.employee_limit} (plan default)` : undefined })}
          </FormGrid>
          <Checkbox className="mt-3" checked={f.trial} onChange={(e) => setF((x) => ({ ...x, trial: e.target.checked }))} label={`Start with a free trial (${cfg.data?.trial_days ?? 30} days)`} />
        </div>
      </div>
    </Modal>
  );
}
