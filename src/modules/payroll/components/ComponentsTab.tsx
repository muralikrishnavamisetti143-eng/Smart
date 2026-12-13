import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Plus } from 'lucide-react';
import { Alert, Badge, Button, Card, CardHeader, Checkbox, DataTable, Drawer, Field, FormGrid, Input, Select, Textarea, type Column } from '@/components/ui';
import { usePermissions } from '@/auth/store';
import { apiErrorMessage } from '@/lib/http';
import { formatDate } from '@/lib/utils';
import { previewComponent, useComponents, useFormulaInputs, useSaveComponent, useStructures } from '../api';
import { Money, MoneyInput, PayStatus, PlaceholderNote, fieldErrors, handleFormError } from './common';
import type { ComponentPreviewResult, SalaryComponent } from '../types';

export function methodSummary(c: SalaryComponent) {
  switch (c.method) {
    case 'fixed':
      return `Fixed ₹${c.amount}`;
    case 'percentage':
      return `${c.percentage}% of ${c.base_component}`;
    case 'formula':
      return c.formula ?? '';
    case 'rate':
      return c.rate ? `₹${c.rate} × ${c.unit_input}` : `Rate not set × ${c.unit_input}`;
    case 'statutory':
      return 'Statutory config';
    default:
      return 'System (loans)';
  }
}

export function ComponentsTab() {
  const comps = useComponents();
  const { can } = usePermissions();
  const [sp, setSp] = useSearchParams();
  const [editing, setEditing] = useState<SalaryComponent | 'new' | null>(null);
  const editCode = sp.get('edit');

  useEffect(() => {
    if (editCode && comps.data) {
      const c = comps.data.find((x) => x.code === editCode);
      if (c) setEditing(c);
    }
  }, [editCode, comps.data]);

  const close = () => {
    setEditing(null);
    if (editCode) {
      sp.delete('edit');
      setSp(sp, { replace: true });
    }
  };

  const cols: Column<SalaryComponent>[] = [
    { key: 'order', header: '#', cell: (c) => <span className="tabular-nums text-ink-muted">{c.order}</span> },
    {
      key: 'code',
      header: 'Component',
      cell: (c) => (
        <div>
          <p className="font-medium text-ink">{c.name}</p>
          <p className="font-mono text-xs text-ink-muted">{c.code}</p>
        </div>
      ),
    },
    { key: 'type', header: 'Type', cell: (c) => <Badge tone={c.type === 'earning' ? 'green' : 'red'}>{c.type === 'earning' ? 'Earning' : 'Deduction'}</Badge> },
    { key: 'method', header: 'Calculation', cell: (c) => <span className="font-mono text-xs">{methodSummary(c)}</span> },
    { key: 'basis', header: 'Basis', cell: (c) => ({ full: 'Full period', prorated: 'Prorated', actuals: 'On actuals' })[c.basis] },
    {
      key: 'flags',
      header: 'Flags',
      cell: (c) => (
        <div className="flex flex-wrap gap-1">
          {c.taxable && <Badge>Taxable</Badge>}
          {c.pf_applicable && <Badge tone="blue">PF</Badge>}
          {c.esi_applicable && <Badge tone="teal">ESI</Badge>}
          {c.needs_confirmation && <PlaceholderNote />}
          {c.method === 'rate' && !c.rate && <Badge tone="red">Blocks payroll</Badge>}
        </div>
      ),
    },
    { key: 'ver', header: 'Version', cell: (c) => <span className="text-xs">v{c.version} · from {formatDate(c.effective_from)}</span> },
    { key: 'status', header: 'Status', cell: (c) => <PayStatus status={c.status} /> },
  ];

  const groups: [string, string, (c: SalaryComponent) => boolean][] = [
    ['Standard earnings & deductions', 'Basic, HRA, DA, conveyance, medical, special allowance', (c) => c.category === 'standard'],
    ['Hospital pay components', 'Night shift, on-call, overtime, duty/risk, shift differential, locum / visiting fees — rates are placeholders until confirmed', (c) => c.category === 'hospital'],
    ['Statutory & system', 'Driven by statutory configuration and loans — not editable here', (c) => c.category === 'statutory' || c.category === 'system'],
  ];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-ink-muted">Evaluation follows the order number. Percentage and formula components can reference only earlier components or inputs.</p>
        {can('payroll.structure.manage') && (
          <Button icon={<Plus className="h-4 w-4" />} onClick={() => setEditing('new')}>
            New component
          </Button>
        )}
      </div>
      {groups.map(([title, sub, f]) => (
        <div key={title}>
          <CardHeader title={title} subtitle={sub} className="mb-2" />
          <DataTable dense columns={cols} rows={comps.data?.filter(f)} rowKey={(c) => c.id} loading={comps.isLoading} error={comps.error ? apiErrorMessage(comps.error) : null} onRetry={comps.refetch} onRowClick={(c) => setEditing(c)} />
        </div>
      ))}
      {editing && <ComponentDrawer component={editing === 'new' ? null : editing} all={comps.data ?? []} onClose={close} readOnly={!can('payroll.structure.manage')} />}
    </div>
  );
}

type Draft = Partial<SalaryComponent>;

function ComponentDrawer({ component, all, onClose, readOnly }: { component: SalaryComponent | null; all: SalaryComponent[]; onClose: () => void; readOnly: boolean }) {
  const inputs = useFormulaInputs();
  const structures = useStructures();
  const save = useSaveComponent();
  const locked = !!component && (component.method === 'statutory' || component.method === 'system');
  const [d, setD] = useState<Draft>(
    component ?? {
      code: '',
      name: '',
      type: 'earning',
      category: 'standard',
      method: 'fixed',
      amount: '',
      basis: 'prorated',
      taxable: true,
      pf_applicable: false,
      esi_applicable: true,
      order: Math.max(0, ...all.filter((c) => c.category !== 'statutory' && c.category !== 'system').map((c) => c.order)) + 2,
      effective_from: new Date().toISOString().slice(0, 10),
      needs_confirmation: false,
    },
  );
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [sampleCtc, setSampleCtc] = useState('600000.00');
  const [sampleStructure, setSampleStructure] = useState('');
  const [preview, setPreview] = useState<ComponentPreviewResult | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setD((x) => ({ ...x, [k]: v }));

  const earlier = useMemo(() => all.filter((c) => c.order < Number(d.order ?? 0) && c.id !== component?.id && c.method !== 'statutory' && c.method !== 'system'), [all, d.order, component]);
  const refs = [...earlier.map((c) => ({ code: c.code, label: c.name })), ...(inputs.data ?? [])];

  useEffect(() => {
    if (locked) return;
    const t = setTimeout(async () => {
      setPreviewing(true);
      try {
        setPreview(await previewComponent({ component: d, sample_ctc_annual: sampleCtc, structure_id: sampleStructure || undefined }));
      } catch (e) {
        setPreview({ ok: false, error: apiErrorMessage(e), references: [], sample_ctc_annual: sampleCtc, lines: [], result: null });
      } finally {
        setPreviewing(false);
      }
    }, 400);
    return () => clearTimeout(t);
  }, [JSON.stringify(d), sampleCtc, sampleStructure, locked]); // eslint-disable-line react-hooks/exhaustive-deps

  const submit = () => {
    const missing: Record<string, string> = {};
    if (!d.name?.trim()) missing.name = 'Required';
    if (!component && !/^[A-Z][A-Z0-9_]{1,30}$/.test(d.code ?? '')) missing.code = 'Use capital letters, numbers and _ (2 to 31 characters)';
    setErrors(missing);
    if (Object.keys(missing).length) return;
    save.mutate(d, {
      onSuccess: onClose,
      onError: (e) => {
        handleFormError(e);
        setErrors(fieldErrors(e));
      },
    });
  };

  return (
    <Drawer
      open
      onClose={onClose}
      width="xl"
      title={component ? `${component.name} (${component.code})` : 'New salary component'}
      footer={
        !readOnly && !locked ? (
          <>
            <Button variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button loading={save.isPending} onClick={submit}>
              {component ? `Save as v${component.version + 1}` : 'Create component'}
            </Button>
          </>
        ) : undefined
      }
    >
      {locked ? (
        <Alert tone="blue" title="Configuration-driven component">
          {component?.method === 'statutory' ? 'Rates, ceilings and slabs come from the effective-dated Statutory configuration.' : 'EMI amounts come from active loan schedules.'}
        </Alert>
      ) : (
        <div className="space-y-5">
          {readOnly && <Alert tone="blue">View only — you do not have permission to edit salary components.</Alert>}
          {component?.needs_confirmation && (
            <Alert tone="amber" title="Placeholder rate">
              {component.description ?? 'Rate/eligibility must be confirmed in writing by HR/Finance before go-live.'}
            </Alert>
          )}
          <fieldset disabled={readOnly} className="space-y-5">
            <FormGrid cols={3}>
              <Field label="Code" required error={errors.code} hint="Uppercase, used in formulas">
                <Input value={d.code ?? ''} disabled={!!component} onChange={(e) => set('code', e.target.value.toUpperCase().replace(/[^A-Z0-9_]/g, ''))} />
              </Field>
              <Field label="Name" required error={errors.name} className="sm:col-span-2">
                <Input value={d.name ?? ''} onChange={(e) => set('name', e.target.value)} />
              </Field>
              <Field label="Type" required error={errors.type}>
                <Select
                  value={d.type}
                  onChange={(e) => setD((x) => ({ ...x, type: e.target.value as Draft['type'], ...(e.target.value === 'deduction' ? { pf_applicable: false, esi_applicable: false, taxable: false } : {}) }))}
                  options={[
                    { value: 'earning', label: 'Earning' },
                    { value: 'deduction', label: 'Deduction' },
                  ]}
                />
              </Field>
              <Field label="Category">
                <Select
                  value={d.category}
                  onChange={(e) => set('category', e.target.value as Draft['category'])}
                  options={[
                    { value: 'standard', label: 'Standard' },
                    { value: 'hospital', label: 'Hospital pay' },
                  ]}
                />
              </Field>
              <Field label="Evaluation order" required error={errors.order} hint="Lower runs first">
                <Input type="number" min={1} value={d.order ?? ''} onChange={(e) => set('order', Number(e.target.value))} />
              </Field>
              <Field label="Method" required error={errors.method}>
                <Select
                  value={d.method}
                  onChange={(e) => set('method', e.target.value as Draft['method'])}
                  options={[
                    { value: 'fixed', label: 'Fixed amount' },
                    { value: 'percentage', label: 'Percentage of component' },
                    { value: 'formula', label: 'Formula' },
                    { value: 'rate', label: 'Rate × units (hospital inputs)' },
                  ]}
                />
              </Field>
              <Field label="Basis">
                <Select
                  value={d.basis}
                  onChange={(e) => set('basis', e.target.value as Draft['basis'])}
                  options={[
                    { value: 'prorated', label: 'Attendance-prorated' },
                    { value: 'full', label: 'Full period' },
                    { value: 'actuals', label: 'On actuals (variable)' },
                  ]}
                />
              </Field>
              <Field label="Effective from" required error={errors.effective_from}>
                <Input type="date" value={d.effective_from ?? ''} onChange={(e) => set('effective_from', e.target.value)} />
              </Field>
            </FormGrid>

            {d.method === 'fixed' && (
              <Field label="Monthly amount" required error={errors.amount}>
                <MoneyInput value={d.amount ?? ''} onChange={(e) => set('amount', e.target.value)} />
              </Field>
            )}
            {d.method === 'percentage' && (
              <FormGrid>
                <Field label="Percentage" required error={errors.percentage}>
                  <Input value={d.percentage ?? ''} onChange={(e) => set('percentage', e.target.value)} placeholder="40" />
                </Field>
                <Field label="Of (earlier component or input)" required error={errors.base_component}>
                  <Select placeholder="Choose base" value={d.base_component ?? ''} onChange={(e) => set('base_component', e.target.value)} options={refs.filter((r) => r.code === 'CTC_M' || earlier.some((c) => c.code === r.code)).map((r) => ({ value: r.code, label: `${r.code} — ${r.label}` }))} />
                </Field>
              </FormGrid>
            )}
            {d.method === 'formula' && (
              <Field label="Formula" required error={errors.formula} hint="Operators + − × ÷ ( ), functions min(), max(), round(). Values in rupees.">
                <Textarea className="font-mono" rows={3} value={d.formula ?? ''} onChange={(e) => set('formula', e.target.value)} placeholder="e.g. (BASIC + DA) / 208 * 2 * OT_HOURS" />
                <div className="mt-2 flex flex-wrap gap-1">
                  {refs.map((r) => (
                    <button key={r.code} type="button" title={r.label} onClick={() => set('formula', `${d.formula ?? ''}${d.formula ? ' ' : ''}${r.code}`)} className="rounded-md border border-slate-200 bg-slate-50 px-2 py-0.5 font-mono text-xs text-ink-soft hover:border-brand-300 hover:bg-brand-50">
                      {r.code}
                    </button>
                  ))}
                </div>
                <p className="mt-1 text-xs text-ink-muted">Only components before order {d.order} are offered — this prevents cycles.</p>
              </Field>
            )}
            {d.method === 'rate' && (
              <FormGrid>
                <Field label="Rate per unit" error={errors.rate} hint="Leave blank only if not yet approved — payroll then raises a MISSING_RATE exception (never assumed).">
                  <MoneyInput value={d.rate ?? ''} onChange={(e) => set('rate', e.target.value)} />
                </Field>
                <Field label="Unit input" required error={errors.unit_input}>
                  <Select placeholder="Choose input" value={d.unit_input ?? ''} onChange={(e) => set('unit_input', e.target.value)} options={(inputs.data ?? []).filter((i) => !['CTC_M', 'PAYABLE_DAYS', 'DAYS_IN_MONTH', 'LOP_DAYS', 'RISK_ELIGIBLE'].includes(i.code)).map((i) => ({ value: i.code, label: i.label }))} />
                </Field>
              </FormGrid>
            )}

            <div className="flex flex-wrap gap-5">
              <Checkbox label="Taxable" checked={!!d.taxable} onChange={(e) => set('taxable', e.target.checked)} />
              <Checkbox label="PF-applicable" checked={!!d.pf_applicable} disabled={d.type !== 'earning'} onChange={(e) => set('pf_applicable', e.target.checked)} />
              <Checkbox label="ESI-applicable" checked={!!d.esi_applicable} disabled={d.type !== 'earning'} onChange={(e) => set('esi_applicable', e.target.checked)} />
              <Checkbox label="Rate pending HR/Finance confirmation" checked={!!d.needs_confirmation} onChange={(e) => set('needs_confirmation', e.target.checked)} />
            </div>
            {(errors.pf_applicable || errors.esi_applicable) && <p className="text-xs text-red-600">{errors.pf_applicable ?? errors.esi_applicable}</p>}
            <Field label="Description">
              <Input value={d.description ?? ''} onChange={(e) => set('description', e.target.value)} />
            </Field>
          </fieldset>

          <Card className="bg-slate-50/60">
            <CardHeader title="Live preview" subtitle={previewing ? 'Calculating…' : 'Server-calculated on a sample salary (sample inputs: 6 night shifts, 8 OT hrs, 3 on-calls, 12 visits)'} />
            <FormGrid>
              <Field label="Sample annual CTC">
                <MoneyInput value={sampleCtc} onChange={(e) => setSampleCtc(e.target.value)} />
              </Field>
              <Field label="Within structure (optional)">
                <Select placeholder="All earlier components" value={sampleStructure} onChange={(e) => setSampleStructure(e.target.value)} options={(structures.data ?? []).map((s) => ({ value: s.id, label: s.name }))} />
              </Field>
            </FormGrid>
            {preview && (
              <div className="mt-4 space-y-3">
                {preview.error ? (
                  <Alert tone="red">{preview.error}</Alert>
                ) : (
                  <div className="flex items-center justify-between rounded-lg bg-white px-3 py-2">
                    <span className="text-sm font-medium">{d.code || 'This component'} =</span>
                    <Money value={preview.result} strong />
                  </div>
                )}
                {preview.references.length > 0 && <p className="text-xs text-ink-muted">References: {preview.references.join(', ')}</p>}
                {preview.lines.length > 0 && (
                  <table className="w-full text-xs">
                    <tbody className="divide-y divide-slate-200">
                      {preview.lines.map((l) => (
                        <tr key={l.code} className={l.code === (d.code || 'DRAFT') ? 'font-semibold text-brand-800' : ''}>
                          <td className="py-1 font-mono">{l.code}</td>
                          <td className="py-1">{l.name}</td>
                          <td className="py-1 text-right">
                            <Money value={l.amount} />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
            )}
          </Card>
        </div>
      )}
    </Drawer>
  );
}
