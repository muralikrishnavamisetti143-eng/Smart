import { useEffect, useState } from 'react';
import { Check, Minus, Pencil, Plus, Trash2 } from 'lucide-react';
import { Badge, Button, Card, Checkbox, ConfirmDialog, DataTable, EmptyState, ErrorState, Field, FormGrid, Input, Modal, PageHeader, ProgressBar, Select, Skeleton, Tabs } from '@/components/ui';
import { Can } from '@/auth/guards';
import { usePermissions } from '@/auth/store';
import { useDepartments, useDesignations } from '@/api/lookups';
import { apiErrorMessage } from '@/lib/http';
import { useCredentialTypes, useDeleteRequirement, useDocumentTypes, useRequirements, useSaveRequirement, type RequirementInput } from '../api';
import type { ComplianceRequirement } from '../types';
import { CADRES, EMPLOYMENT_TYPES, today } from '../components/status';

function MultiCheck({ options, value, onChange, label }: { options: { value: string; label: string }[]; value: string[]; onChange: (v: string[]) => void; label: string }) {
  return (
    <fieldset>
      <legend className="mb-1.5 text-xs font-medium text-ink-soft">{label}</legend>
      <div className="flex max-h-36 flex-wrap gap-x-4 gap-y-1.5 overflow-y-auto rounded-lg border border-slate-200 p-2">
        {options.map((o) => (
          <Checkbox key={o.value} label={o.label} checked={value.includes(o.value)} onChange={(e) => onChange(e.target.checked ? [...value, o.value] : value.filter((x) => x !== o.value))} />
        ))}
      </div>
    </fieldset>
  );
}

function RequirementModal({ open, onClose, existing }: { open: boolean; onClose: () => void; existing?: ComplianceRequirement | null }) {
  const credTypes = useCredentialTypes();
  const docTypes = useDocumentTypes();
  const depts = useDepartments();
  const save = useSaveRequirement();
  const [f, setF] = useState<RequirementInput>({ name: '', kind: 'credential', type_key: '', applies_to: {}, blocking: false, grace_days: 0, validity_rule: '', effective_from: today() });
  const [err, setErr] = useState<Record<string, string>>({});
  useEffect(() => {
    if (!open) return;
    setErr({});
    setF(
      existing
        ? { id: existing.id, name: existing.name, kind: existing.kind, type_key: existing.type_key, applies_to: existing.applies_to, blocking: existing.blocking, grace_days: existing.grace_days, validity_rule: existing.validity_rule, effective_from: existing.effective_from }
        : { name: '', kind: 'credential', type_key: '', applies_to: {}, blocking: false, grace_days: 0, validity_rule: '', effective_from: today() },
    );
  }, [open, existing]);
  const typeOpts = f.kind === 'document' ? (docTypes.data ?? []).map((t) => ({ value: t.id, label: t.name })) : (credTypes.data ?? []).map((t) => ({ value: t.key, label: t.label }));
  const submit = () => {
    const e: Record<string, string> = {};
    if (!f.name.trim()) e.name = 'Required';
    if (!f.type_key) e.type_key = 'Required';
    if (f.grace_days < 0 || f.grace_days > 180) e.grace_days = '0–180 days';
    setErr(e);
    if (Object.keys(e).length) return;
    save.mutate(f, { onSuccess: onClose });
  };
  const at = f.applies_to;
  return (
    <Modal
      open={open}
      onClose={onClose}
      size="lg"
      title={existing ? `Edit requirement (v${existing.version} → v${existing.version + 1})` : 'New compliance requirement'}
      description="Changes are versioned and re-evaluate compliance for everyone they apply to."
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={submit} loading={save.isPending}>
            Save requirement
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <FormGrid>
          <Field label="Name" required error={err.name} className="sm:col-span-2">
            <Input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
          </Field>
          <Field label="Kind" required>
            <Select value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value as RequirementInput['kind'], type_key: '' })} options={[{ value: 'credential', label: 'Credential / licence' }, { value: 'training', label: 'Training / certification' }, { value: 'document', label: 'Document' }]} />
          </Field>
          <Field label="Required item" required error={err.type_key}>
            <Select value={f.type_key} onChange={(e) => setF({ ...f, type_key: e.target.value })} options={typeOpts} placeholder="Select" />
          </Field>
        </FormGrid>
        <p className="text-xs text-ink-muted">Applies to employees matching ALL selected criteria (leave a group empty to ignore it).</p>
        <MultiCheck label="Cadres" options={CADRES} value={at.cadres ?? []} onChange={(v) => setF({ ...f, applies_to: { ...at, cadres: v } })} />
        <MultiCheck label="Departments" options={(depts.data ?? []).map((d) => ({ value: d.id, label: d.code }))} value={at.department_ids ?? []} onChange={(v) => setF({ ...f, applies_to: { ...at, department_ids: v } })} />
        <MultiCheck label="Employment types" options={EMPLOYMENT_TYPES} value={at.employment_types ?? []} onChange={(v) => setF({ ...f, applies_to: { ...at, employment_types: v } })} />
        <FormGrid cols={3}>
          <div className="flex items-end pb-2">
            <Checkbox label="Blocking (fitness-to-work gate)" checked={f.blocking} onChange={(e) => setF({ ...f, blocking: e.target.checked })} />
          </div>
          <Field label="Grace days" error={err.grace_days} hint={f.blocking && f.grace_days === 0 ? 'Strict — blocks on expiry' : undefined}>
            <Input type="number" min={0} max={180} value={f.grace_days} onChange={(e) => setF({ ...f, grace_days: Number(e.target.value) })} />
          </Field>
          <Field label="Effective from">
            <Input type="date" value={f.effective_from} onChange={(e) => setF({ ...f, effective_from: e.target.value })} />
          </Field>
        </FormGrid>
        <Field label="Validity rule">
          <Input value={f.validity_rule} onChange={(e) => setF({ ...f, validity_rule: e.target.value })} placeholder="e.g. Re-certify every 2 years" />
        </Field>
      </div>
    </Modal>
  );
}

export function RequirementsPage() {
  const q = useRequirements();
  const desigs = useDesignations();
  const del = useDeleteRequirement();
  const { can } = usePermissions();
  const [tab, setTab] = useState('list');
  const [edit, setEdit] = useState<ComplianceRequirement | null | undefined>(undefined);
  const [remove, setRemove] = useState<ComplianceRequirement | null>(null);

  const cell = (r: ComplianceRequirement, d: { id: string; cadre: string }) => {
    const a = r.applies_to;
    const cadreOk = !a.cadres?.length || a.cadres.includes(d.cadre);
    const desOk = !a.designation_ids?.length || a.designation_ids.includes(d.id);
    if (!cadreOk || !desOk) return null;
    return a.department_ids?.length || a.employment_types?.length ? 'conditional' : 'required';
  };

  return (
    <div>
      <PageHeader
        title="Requirements matrix"
        subtitle="Which credentials and documents are required per designation, department and employment type — and which block clinical rostering."
        actions={
          <Can permission="compliance.manage">
            <Button icon={<Plus className="h-4 w-4" />} onClick={() => setEdit(null)}>
              New requirement
            </Button>
          </Can>
        }
      />
      <Tabs className="mb-4" value={tab} onChange={setTab} tabs={[{ key: 'list', label: 'Requirements' }, { key: 'matrix', label: 'Matrix by designation' }]} />
      {q.isLoading ? (
        <Skeleton className="h-72" />
      ) : q.error ? (
        <Card>
          <ErrorState message={apiErrorMessage(q.error)} onRetry={() => q.refetch()} />
        </Card>
      ) : tab === 'list' ? (
        <DataTable
          rows={q.data}
          rowKey={(r) => r.id}
          empty={<EmptyState title="No requirements configured" />}
          columns={[
            { key: 'n', header: 'Requirement', cell: (r) => <div><p className="font-medium text-ink">{r.name}</p><p className="text-xs text-ink-muted">{r.type_label} · v{r.version} from {r.effective_from}</p></div> },
            { key: 'k', header: 'Kind', cell: (r) => <Badge tone={r.kind === 'document' ? 'gray' : r.kind === 'training' ? 'teal' : 'blue'}>{r.kind}</Badge> },
            { key: 'a', header: 'Applies to', cell: (r) => <span className="text-sm">{r.applies_to_label}</span> },
            { key: 'b', header: 'Gate', cell: (r) => (r.blocking ? <Badge tone="red">{r.grace_days ? `Blocking after ${r.grace_days}d grace` : 'Blocking (strict)'}</Badge> : <Badge tone="gray">{r.grace_days ? `Advisory · ${r.grace_days}d grace` : 'Advisory'}</Badge>) },
            { key: 'v', header: 'Validity', cell: (r) => <span className="text-xs">{r.validity_rule || '—'}</span> },
            {
              key: 'c',
              header: 'Coverage',
              cell: (r) => {
                const p = r.applicable_count ? Math.round((r.compliant_count / r.applicable_count) * 100) : null;
                return (
                  <div className="w-32">
                    <p className="mb-1 text-xs">{p === null ? '—' : `${p}%`} <span className="text-ink-muted">({r.compliant_count}/{r.applicable_count})</span></p>
                    <ProgressBar value={p ?? 0} tone={p === null ? 'blue' : p >= 95 ? 'green' : p >= 80 ? 'amber' : 'red'} label={`${r.name} coverage`} />
                  </div>
                );
              },
            },
            {
              key: 'x',
              header: '',
              cell: (r) =>
                can('compliance.manage') ? (
                  <div className="flex gap-1">
                    <Button size="icon" variant="ghost" aria-label={`Edit ${r.name}`} onClick={() => setEdit(r)}>
                      <Pencil className="h-4 w-4" />
                    </Button>
                    <Button size="icon" variant="ghost" aria-label={`Delete ${r.name}`} onClick={() => setRemove(r)}>
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  </div>
                ) : null,
            },
          ]}
        />
      ) : (
        <Card padded={false} className="overflow-x-auto">
          <table className="min-w-full text-xs">
            <thead className="bg-slate-50">
              <tr>
                <th scope="col" className="sticky left-0 bg-slate-50 px-3 py-2 text-left font-semibold text-ink-muted">Designation</th>
                {q.data!.map((r) => (
                  <th key={r.id} scope="col" className="min-w-[90px] px-2 py-2 text-center font-semibold text-ink-muted" title={r.applies_to_label}>
                    {r.name}
                    {r.blocking && <span className="block text-[10px] font-normal text-red-700">blocking</span>}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {(desigs.data ?? []).map((d) => (
                <tr key={d.id}>
                  <th scope="row" className="sticky left-0 bg-white px-3 py-2 text-left font-medium text-ink">{d.name}</th>
                  {q.data!.map((r) => {
                    const v = cell(r, d);
                    return (
                      <td key={r.id} className="px-2 py-2 text-center">
                        {v === 'required' ? (
                          <span className={r.blocking ? 'inline-flex items-center gap-0.5 text-red-700' : 'inline-flex items-center gap-0.5 text-emerald-700'}>
                            <Check className="h-4 w-4" aria-hidden />
                            <span className="sr-only">{r.blocking ? 'Required, blocking' : 'Required'}</span>
                          </span>
                        ) : v === 'conditional' ? (
                          <span className="text-amber-700" title={r.applies_to_label}>
                            Cond.
                          </span>
                        ) : (
                          <Minus className="mx-auto h-3 w-3 text-slate-300" aria-label="Not required" />
                        )}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
          <p className="border-t border-slate-100 px-3 py-2 text-xs text-ink-muted">
            <Check className="inline h-3 w-3 text-red-700" aria-hidden /> required &amp; blocking · <Check className="inline h-3 w-3 text-emerald-700" aria-hidden /> required, advisory · Cond. = depends on department / employment type
          </p>
        </Card>
      )}
      <RequirementModal open={edit !== undefined} onClose={() => setEdit(undefined)} existing={edit} />
      <ConfirmDialog
        open={!!remove}
        onClose={() => setRemove(null)}
        title="Remove requirement?"
        message={`“${remove?.name}” will no longer be evaluated. Requirements referenced by active fitness blocks cannot be removed.`}
        tone="danger"
        confirmLabel="Remove"
        loading={del.isPending}
        onConfirm={() => remove && del.mutate(remove.id, { onSuccess: () => setRemove(null) })}
      />
    </div>
  );
}
