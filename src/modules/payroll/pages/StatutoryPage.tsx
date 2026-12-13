import { useState } from 'react';
import { CheckCircle2, Pencil, Plus } from 'lucide-react';
import { Alert, Badge, Button, Card, CardHeader, Checkbox, ConfirmDialog, DescriptionList, Drawer, EmptyState, Field, FormGrid, Input, PageHeader, Select, Tabs } from '@/components/ui';
import { usePermissions } from '@/auth/store';
import { formatDate, formatDateTime } from '@/lib/utils';
import { useConfirmStatutory, useSaveStatutory, useStatutory } from '../api';
import { Money, MoneyInput, PayStatus, PlaceholderNote, QueryState, fieldErrors, handleFormError } from '../components/common';
import type { Slab, StatutoryConfig, StatutoryType } from '../types';

const TYPES: { key: StatutoryType; label: string; desc: string }[] = [
  { key: 'PF', label: 'Provident Fund', desc: 'Employee & employer rates, wage ceiling, applicability' },
  { key: 'ESI', label: 'ESI', desc: 'Rates and wage threshold' },
  { key: 'PT', label: 'Professional Tax', desc: 'Slab table per state' },
  { key: 'TDS', label: 'TDS / Income tax', desc: 'Regime, slabs, standard deduction, rebate, cess' },
  { key: 'LWF', label: 'Labour Welfare Fund', desc: 'Contribution amounts, frequency, state' },
];

const PARAM_LABELS: Record<string, string> = {
  employee_rate: 'Employee rate (%)',
  employer_rate: 'Employer rate (%)',
  wage_ceiling: 'Wage ceiling',
  cap_at_ceiling: 'Cap contribution at ceiling',
  applicability: 'Applicability',
  wage_threshold: 'Wage threshold',
  regime: 'Default regime',
  standard_deduction: 'Standard deduction',
  rebate_limit: 'Rebate up to taxable income',
  cess_rate: 'Health & education cess (%)',
  professional_fee_rate: 'TDS on professional fees (%)',
  employee_amount: 'Employee amount',
  employer_amount: 'Employer amount',
  frequency: 'Frequency',
  deduction_months: 'Deduction month(s)',
};
/** What the backend needs before it accepts a version. */
const REQUIRED_PARAMS: Partial<Record<StatutoryType, string[]>> = { PF: ['employee_rate', 'employer_rate'], ESI: ['employee_rate', 'employer_rate', 'wage_threshold'], LWF: ['employee_amount'] };
const RATE_PARAMS = ['employee_rate', 'employer_rate', 'cess_rate', 'professional_fee_rate'];
const MONEY_PARAMS = ['wage_ceiling', 'wage_threshold', 'standard_deduction', 'rebate_limit', 'employee_amount', 'employer_amount'];

export default function StatutoryPage() {
  const q = useStatutory();
  const [type, setType] = useState<StatutoryType>('PF');
  const [editing, setEditing] = useState<{ base: StatutoryConfig | null; mode: 'new' | 'edit' } | null>(null);
  const [confirming, setConfirming] = useState<StatutoryConfig | null>(null);
  const confirm = useConfirmStatutory();
  const { can } = usePermissions();
  const list = q.data?.filter((s) => s.type === type) ?? [];
  const active = list.find((s) => s.status === 'active');
  const meta = TYPES.find((t) => t.key === type)!;

  return (
    <div>
      <PageHeader title="Statutory configuration" subtitle="Parameterised and effective-dated — never hard-coded. Active versions are immutable; changes take a new version with a future effective date." />
      <Alert tone="amber" className="mb-5" title="Rates must be confirmed in writing by Finance">
        Values shown are configuration, not assumptions. Unconfirmed versions are flagged and listed on the payroll dashboard.
      </Alert>
      <Tabs className="mb-5" value={type} onChange={(k) => setType(k as StatutoryType)} tabs={TYPES.map((t) => ({ key: t.key, label: t.label, count: q.data?.filter((s) => s.type === t.key && s.status !== 'superseded' && !s.confirmed_by_finance).length || undefined }))} />
      <QueryState isLoading={q.isLoading} error={q.error} onRetry={q.refetch}>
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <p className="text-sm text-ink-muted">{meta.desc}</p>
          {can('payroll.statutory.manage') && (
            <Button icon={<Plus className="h-4 w-4" />} onClick={() => setEditing({ base: active ?? list[0] ?? null, mode: 'new' })}>
              New version
            </Button>
          )}
        </div>
        {list.length === 0 ? (
          <Card>
            <EmptyState title={`No ${meta.label} configuration`} description="Payroll compute is blocked (MISSING_STATUTORY_CONFIG) until one is active." />
          </Card>
        ) : (
          <div className="space-y-4">
            {list.map((s) => (
              <Card key={s.id} className={s.status === 'superseded' ? 'opacity-75' : undefined}>
                <CardHeader
                  title={
                    <span className="flex flex-wrap items-center gap-2">
                      {s.jurisdiction} · v{s.version} <PayStatus status={s.status} />
                      {s.confirmed_by_finance ? (
                        <Badge tone="green" icon={<CheckCircle2 className="h-3 w-3" />}>
                          Confirmed by {s.confirmed_by_name}
                        </Badge>
                      ) : (
                        <PlaceholderNote>Awaiting Finance confirmation</PlaceholderNote>
                      )}
                    </span>
                  }
                  subtitle={`Effective ${formatDate(s.effective_from)}${s.effective_to ? ` → ${formatDate(s.effective_to)}` : ''} · updated by ${s.updated_by_name}, ${formatDateTime(s.updated_at)}`}
                  actions={
                    <>
                      {s.status === 'scheduled' && can('payroll.statutory.manage') && (
                        <Button size="sm" variant="ghost" icon={<Pencil className="h-3.5 w-3.5" />} onClick={() => setEditing({ base: s, mode: 'edit' })}>
                          Edit
                        </Button>
                      )}
                      {!s.confirmed_by_finance && s.status !== 'superseded' && can('payroll.approve') && (
                        <Button size="sm" variant="outline" onClick={() => setConfirming(s)}>
                          Confirm
                        </Button>
                      )}
                    </>
                  }
                />
                <ParamsView config={s} />
                {s.notes && <p className="mt-3 text-xs text-ink-muted">{s.notes}</p>}
              </Card>
            ))}
          </div>
        )}
      </QueryState>
      {editing && <StatutoryDrawer type={type} base={editing.base} mode={editing.mode} onClose={() => setEditing(null)} />}
      <ConfirmDialog
        open={!!confirming}
        onClose={() => setConfirming(null)}
        title="Confirm statutory configuration"
        tone="success"
        confirmLabel="Confirm as Finance"
        loading={confirm.isPending}
        message={`You confirm the ${confirming?.type} parameters for ${confirming?.jurisdiction} (v${confirming?.version}) match the written Finance approval. The person who entered it cannot confirm it.`}
        onConfirm={() => confirming && confirm.mutate(confirming.id, { onSuccess: () => setConfirming(null) })}
      />
    </div>
  );
}

function ParamsView({ config }: { config: StatutoryConfig }) {
  const entries = Object.entries(config.params).filter(([k]) => k !== 'slabs');
  const slabs = config.params.slabs as Slab[] | undefined;
  return (
    <div className="space-y-4">
      {entries.length > 0 && (
        <DescriptionList
          cols={3}
          items={entries.map(([k, v]) => ({
            label: PARAM_LABELS[k] ?? k,
            value: typeof v === 'boolean' ? (v ? 'Yes' : 'No') : MONEY_PARAMS.includes(k) ? <Money value={String(v)} /> : String(v ?? '—'),
          }))}
        />
      )}
      {slabs && (
        <table className="w-full max-w-xl text-sm">
          <thead>
            <tr className="text-left text-xs uppercase text-ink-muted">
              <th className="py-1">From</th>
              <th className="py-1">To</th>
              <th className="py-1 text-right">{config.type === 'TDS' ? 'Rate' : 'Amount / month'}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {slabs.map((sl, i) => (
              <tr key={i}>
                <td className="py-1">
                  <Money value={sl.from} />
                </td>
                <td className="py-1">{sl.to ? <Money value={sl.to} /> : 'and above'}</td>
                <td className="py-1 text-right">{config.type === 'TDS' ? `${sl.rate}%` : <Money value={sl.amount} />}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

const DEFAULTS: Record<StatutoryType, Record<string, string | boolean | Slab[]>> = {
  PF: { employee_rate: '', employer_rate: '', wage_ceiling: '', cap_at_ceiling: true, applicability: '' },
  ESI: { employee_rate: '', employer_rate: '', wage_threshold: '' },
  PT: { slabs: [{ from: '0.00', to: null, amount: '0.00' }] },
  TDS: { regime: 'new', standard_deduction: '', rebate_limit: '', cess_rate: '', professional_fee_rate: '10', slabs: [{ from: '0.00', to: null, rate: '0' }] },
  LWF: { employee_amount: '', employer_amount: '', frequency: 'annual', deduction_months: '12' },
};

function StatutoryDrawer({ type, base, mode, onClose }: { type: StatutoryType; base: StatutoryConfig | null; mode: 'new' | 'edit'; onClose: () => void }) {
  const save = useSaveStatutory();
  const tomorrow = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
  const [jurisdiction, setJurisdiction] = useState(base?.jurisdiction ?? '');
  const [eff, setEff] = useState(mode === 'edit' ? base!.effective_from : tomorrow);
  const [notes, setNotes] = useState(mode === 'edit' ? base?.notes ?? '' : '');
  const [params, setParams] = useState<Record<string, string | boolean | null | Slab[]>>(JSON.parse(JSON.stringify(base?.params ?? DEFAULTS[type])));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const slabs = (params.slabs as Slab[] | undefined) ?? null;
  const setSlab = (i: number, k: keyof Slab, v: string) => setParams((p) => ({ ...p, slabs: (p.slabs as Slab[]).map((s, j) => (j === i ? { ...s, [k]: k === 'to' && v === '' ? null : v } : s)) }));
  const scalarKeys = Object.keys(DEFAULTS[type]).filter((k) => k !== 'slabs');

  return (
    <Drawer
      open
      onClose={onClose}
      width="lg"
      title={mode === 'edit' ? `Edit scheduled ${type} v${base?.version}` : `New ${type} version`}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            loading={save.isPending}
            onClick={() => {
              const bad: Record<string, string> = {};
              for (const k of scalarKeys) {
                const v = String(params[k] ?? '').trim();
                if (!v && REQUIRED_PARAMS[type]?.includes(k)) bad[`params.${k}`] = 'Required';
                else if (v && RATE_PARAMS.includes(k) && !(Number(v) >= 0 && Number(v) <= 100)) bad[`params.${k}`] = 'Enter a percentage between 0 and 100';
              }
              if (slabs?.some((x) => !x.from || !(type === 'TDS' ? x.rate : x.amount))) bad['params.slabs'] = `Fill in "From" and ${type === 'TDS' ? 'the rate' : 'the amount'} on every row`;
              setErrors(bad);
              if (Object.keys(bad).length) return;
              save.mutate(
                { ...(mode === 'edit' ? { id: base!.id } : {}), type, jurisdiction, effective_from: eff, params, notes: notes || null },
                {
                  onSuccess: onClose,
                  onError: (e) => {
                    handleFormError(e);
                    setErrors(fieldErrors(e));
                  },
                },
              );
            }}
          >
            Save version
          </Button>
        </>
      }
    >
      <div className="space-y-5">
        <Alert tone="blue">A version effective today or earlier becomes active immediately and supersedes the previous one; a future date is scheduled. Every version needs Finance confirmation.</Alert>
        <FormGrid>
          <Field label="Jurisdiction" error={errors.jurisdiction} hint="State name, or leave blank for all of India">
            <Input value={jurisdiction} onChange={(e) => setJurisdiction(e.target.value)} placeholder="e.g. Karnataka" />
          </Field>
          <Field label="Effective from" required error={errors.effective_from}>
            <Input type="date" value={eff} onChange={(e) => setEff(e.target.value)} />
          </Field>
        </FormGrid>
        <FormGrid>
          {scalarKeys.map((k) => {
            const v = params[k];
            const err = errors[`params.${k}`];
            if (typeof v === 'boolean' || k === 'cap_at_ceiling')
              return (
                <Field key={k} label={PARAM_LABELS[k]}>
                  <Checkbox checked={!!v} onChange={(e) => setParams((p) => ({ ...p, [k]: e.target.checked }))} label="Enabled" />
                </Field>
              );
            if (k === 'regime')
              return (
                <Field key={k} label={PARAM_LABELS[k]}>
                  <Select value={String(v ?? 'new')} onChange={(e) => setParams((p) => ({ ...p, [k]: e.target.value }))} options={[{ value: 'new', label: 'New regime' }, { value: 'old', label: 'Old regime' }]} />
                </Field>
              );
            if (k === 'frequency')
              return (
                <Field key={k} label={PARAM_LABELS[k]}>
                  <Select value={String(v ?? 'annual')} onChange={(e) => setParams((p) => ({ ...p, [k]: e.target.value }))} options={[{ value: 'monthly', label: 'Monthly' }, { value: 'half_yearly', label: 'Half-yearly' }, { value: 'annual', label: 'Annual' }]} />
                </Field>
              );
            return (
              <Field key={k} label={PARAM_LABELS[k] ?? k} required={REQUIRED_PARAMS[type]?.includes(k)} error={err} className={k === 'applicability' ? 'sm:col-span-2' : undefined} hint={k === 'deduction_months' ? 'Comma-separated month numbers, e.g. 6,12' : undefined}>
                {MONEY_PARAMS.includes(k) ? <MoneyInput value={String(v ?? '')} onChange={(e) => setParams((p) => ({ ...p, [k]: e.target.value }))} /> : <Input value={String(v ?? '')} onChange={(e) => setParams((p) => ({ ...p, [k]: e.target.value }))} />}
              </Field>
            );
          })}
        </FormGrid>
        {slabs && (
          <Field label={type === 'TDS' ? 'Tax slabs (annual taxable income)' : 'PT slabs (monthly gross)'} error={errors['params.slabs'] ?? Object.entries(errors).find(([k]) => k.startsWith('params.slabs.'))?.[1]}>
            <div className="space-y-2">
              {slabs.map((s, i) => (
                <div key={i} className="grid grid-cols-[1fr_1fr_1fr_auto] gap-2">
                  <MoneyInput aria-label="From" value={s.from} onChange={(e) => setSlab(i, 'from', e.target.value)} />
                  <MoneyInput aria-label="To (blank = and above)" placeholder="and above" value={s.to ?? ''} onChange={(e) => setSlab(i, 'to', e.target.value)} />
                  {type === 'TDS' ? <Input aria-label="Rate %" value={s.rate ?? ''} onChange={(e) => setSlab(i, 'rate', e.target.value)} placeholder="%" /> : <MoneyInput aria-label="Amount" value={s.amount ?? ''} onChange={(e) => setSlab(i, 'amount', e.target.value)} />}
                  <Button variant="ghost" size="sm" aria-label="Remove slab" disabled={slabs.length === 1} onClick={() => setParams((p) => ({ ...p, slabs: (p.slabs as Slab[]).filter((_, j) => j !== i) }))}>
                    ✕
                  </Button>
                </div>
              ))}
              <Button size="sm" variant="ghost" onClick={() => setParams((p) => ({ ...p, slabs: [...(p.slabs as Slab[]), type === 'TDS' ? { from: '', to: null, rate: '' } : { from: '', to: null, amount: '' }] }))}>
                + Add slab
              </Button>
            </div>
          </Field>
        )}
        <Field label="Notes / source of approval">
          <Input value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="e.g. Finance memo FIN/2027/04" />
        </Field>
      </div>
    </Drawer>
  );
}
