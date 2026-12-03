import { useEffect, useState } from 'react';
import { Eye, FormInput, Pencil, Plus, Power, Trash2 } from 'lucide-react';
import {
  Alert,
  Badge,
  Button,
  Card,
  CardHeader,
  Checkbox,
  ConfirmDialog,
  DataTable,
  EmptyState,
  Field,
  FormGrid,
  Input,
  Modal,
  PageHeader,
  Select,
  Tabs,
  type Column,
} from '@/components/ui';
import { ROLE_LABELS } from '@/auth/rbac';
import { apiErrorCode, apiErrorMessage } from '@/lib/http';
import { titleCase } from '@/lib/utils';
import { customFieldApi, fieldErrorsOf, K, useAdminMutation, useCustomFieldEntities, useCustomFields, useMasterTypes } from '../api';
import { ActiveBadge, AdminCrumbs, ConflictBanner } from '../components/common';
import { CustomFieldPreview } from '../components/CustomFieldPreview';
import type { CustomField, CustomFieldType } from '../types';

const TYPES: { value: CustomFieldType; label: string }[] = [
  { value: 'text', label: 'Short text' },
  { value: 'textarea', label: 'Long text' },
  { value: 'number', label: 'Number' },
  { value: 'date', label: 'Date' },
  { value: 'select', label: 'Dropdown (single)' },
  { value: 'multiselect', label: 'Multi-select' },
  { value: 'boolean', label: 'Yes / No' },
  { value: 'email', label: 'Email' },
  { value: 'phone', label: 'Phone' },
];
const ROLE_OPTIONS = Object.entries(ROLE_LABELS).map(([value, label]) => ({ value, label }));

export default function CustomFieldsPage() {
  const entities = useCustomFieldEntities();
  const [entity, setEntity] = useState('employee');
  const { data, isLoading, error, refetch } = useCustomFields(entity);
  const [edit, setEdit] = useState<CustomField | 'new' | null>(null);
  const [toggle, setToggle] = useState<CustomField | null>(null);
  const [previewRole, setPreviewRole] = useState('hr_manager');

  const toggleM = useAdminMutation((f: CustomField) => customFieldApi.update(f.id, { active: !f.active, version: f.version }), {
    invalidate: [K.customFields],
    success: (f) => (f.active ? 'Field reactivated' : 'Field deactivated — stored values are kept'),
    onSuccess: () => setToggle(null),
  });

  const columns: Column<CustomField>[] = [
    { key: 'order', header: '#', cell: (f) => <span className="text-xs tabular-nums text-ink-muted">{f.sort_order}</span> },
    {
      key: 'label',
      header: 'Field',
      cell: (f) => (
        <div>
          <p className="font-medium text-ink">
            {f.label}
            {f.required && <span className="ml-0.5 text-red-500">*</span>}
          </p>
          <p className="font-mono text-xs text-ink-muted">{f.field_key}</p>
        </div>
      ),
    },
    { key: 'type', header: 'Type', cell: (f) => TYPES.find((t) => t.value === f.data_type)?.label },
    { key: 'section', header: 'Section', cell: (f) => f.section ?? '—' },
    {
      key: 'rules',
      header: 'Validation',
      cell: (f) => (
        <div className="flex flex-wrap gap-1 text-xs">
          {f.validation.max_length != null && <Badge tone="gray">≤ {f.validation.max_length} chars</Badge>}
          {f.validation.min != null && <Badge tone="gray">min {f.validation.min}</Badge>}
          {f.validation.max != null && <Badge tone="gray">max {f.validation.max}</Badge>}
          {f.validation.regex && <Badge tone="gray">pattern</Badge>}
          {(f.options.length > 0 || f.options_ref) && <Badge tone="gray">{f.options_ref ? `list: ${f.options_ref}` : `${f.options.length} options`}</Badge>}
        </div>
      ),
    },
    { key: 'visible', header: 'Visible to', cell: (f) => <span className="text-xs">{f.visible_roles.length ? f.visible_roles.map((r) => ROLE_LABELS[r as keyof typeof ROLE_LABELS] ?? r).join(', ') : 'Everyone with form access'}</span> },
    { key: 'status', header: 'Status', cell: (f) => <ActiveBadge active={f.active} /> },
    {
      key: 'a',
      header: <span className="sr-only">Actions</span>,
      align: 'right',
      cell: (f) => (
        <div className="flex justify-end gap-1">
          <Button size="sm" variant="ghost" icon={<Pencil className="h-3.5 w-3.5" />} onClick={() => setEdit(f)}>
            Edit
          </Button>
          <Button size="sm" variant="ghost" icon={<Power className="h-3.5 w-3.5" />} onClick={() => setToggle(f)}>
            {f.active ? 'Deactivate' : 'Activate'}
          </Button>
        </div>
      ),
    },
  ];

  return (
    <div>
      <PageHeader
        breadcrumbs={<AdminCrumbs items={[{ label: 'Custom fields' }]} />}
        title="Custom fields"
        subtitle="Approved extra fields on selected forms, stored as controlled metadata (no schema changes). Field keys are permanent; deactivate instead of deleting."
        actions={
          <Button icon={<Plus className="h-4 w-4" />} onClick={() => setEdit('new')}>
            Add field
          </Button>
        }
      />
      <Tabs className="mb-4" value={entity} onChange={setEntity} tabs={(entities.data ?? [{ value: 'employee', label: 'Employee profile', count: 0 }]).map((e) => ({ key: e.value, label: e.label, count: e.count }))} />
      <div className="grid grid-cols-1 gap-4 2xl:grid-cols-[minmax(0,1fr)_420px]">
        <DataTable
          columns={columns}
          rows={data}
          rowKey={(f) => f.id}
          loading={isLoading}
          error={error ? apiErrorMessage(error) : null}
          onRetry={() => refetch()}
          empty={<EmptyState icon={FormInput} title="No custom fields on this form" action={<Button onClick={() => setEdit('new')}>Add field</Button>} />}
        />
        <Card className="h-fit">
          <CardHeader
            title={
              <span className="flex items-center gap-1.5">
                <Eye className="h-4 w-4" aria-hidden /> Form preview
              </span>
            }
            subtitle="As rendered for the selected role. Type to try validation."
            actions={<Select value={previewRole} onChange={(e) => setPreviewRole(e.target.value)} options={ROLE_OPTIONS} aria-label="Preview as role" className="w-40" />}
          />
          <CustomFieldPreview key={`${entity}:${previewRole}:${data?.map((f) => f.version).join(',')}`} fields={data ?? []} role={previewRole} />
        </Card>
      </div>
      {edit && <FieldModal entity={entity} entityLabel={entities.data?.find((e) => e.value === entity)?.label ?? entity} field={edit === 'new' ? null : edit} nextOrder={((data ?? []).reduce((m, f) => Math.max(m, f.sort_order), 0) || 0) + 10} onClose={() => setEdit(null)} />}
      <ConfirmDialog
        open={!!toggle}
        onClose={() => setToggle(null)}
        onConfirm={() => toggle && toggleM.mutate(toggle)}
        loading={toggleM.isPending}
        tone={toggle?.active ? 'danger' : 'success'}
        confirmLabel={toggle?.active ? 'Deactivate' : 'Reactivate'}
        title={toggle?.active ? `Deactivate “${toggle?.label}”?` : `Reactivate “${toggle?.label}”?`}
        message={toggle?.active ? 'The field disappears from the form. Values already captured are kept and remain in history and exports.' : 'The field appears on the form again with previously captured values.'}
      />
    </div>
  );
}

function FieldModal({ entity, entityLabel, field, nextOrder, onClose }: { entity: string; entityLabel: string; field: CustomField | null; nextOrder: number; onClose: () => void }) {
  const masters = useMasterTypes();
  const [f, setF] = useState<Partial<CustomField>>(
    field ?? { entity_type: entity, field_key: '', label: '', data_type: 'text', required: false, options: [], options_ref: null, validation: {}, help_text: '', section: '', visible_roles: [], editable_roles: [], sort_order: nextOrder, active: true },
  );
  const [optionSource, setOptionSource] = useState<'inline' | 'master'>(field?.options_ref ? 'master' : 'inline');
  const [fe, setFe] = useState<Record<string, string>>({});
  const [err, setErr] = useState<unknown>(null);
  const set = (p: Partial<CustomField>) => setF((s) => ({ ...s, ...p }));
  const isChoice = f.data_type === 'select' || f.data_type === 'multiselect';
  // Suggest a key from the label for new fields.
  useEffect(() => {
    if (!field && f.label && !fe.field_key) set({ field_key: f.label.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40) });
  }, [f.label]); // eslint-disable-line react-hooks/exhaustive-deps

  const save = useAdminMutation(
    () => {
      const body: Partial<CustomField> = {
        ...f,
        options: isChoice && optionSource === 'inline' ? (f.options ?? []) : [],
        options_ref: isChoice && optionSource === 'master' ? f.options_ref : null,
        help_text: f.help_text || null,
        section: f.section || null,
      };
      return field ? customFieldApi.update(field.id, { ...body, field_key: undefined, entity_type: undefined, data_type: undefined, version: field.version }) : customFieldApi.create(body);
    },
    {
      invalidate: [K.customFields],
      success: field ? 'Field updated' : 'Field added to the form',
      quietCodes: ['validation_error', 'DUPLICATE_CODE'],
      onSuccess: onClose,
      onError: (e) => {
        setErr(e);
        const errs = fieldErrorsOf(e);
        if (apiErrorCode(e) === 'DUPLICATE_CODE') errs.field_key = 'This key already exists on this form';
        setFe(errs);
      },
    },
  );

  const toggleRole = (key: 'visible_roles' | 'editable_roles', r: string, on: boolean) => set({ [key]: on ? [...(f[key] ?? []), r] : (f[key] ?? []).filter((x) => x !== r) });

  return (
    <Modal
      open
      onClose={onClose}
      size="xl"
      title={field ? `Edit “${field.label}”` : `Add field to ${entityLabel}`}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button loading={save.isPending} onClick={() => save.mutate(undefined)}>
            Save
          </Button>
        </>
      }
    >
      <ConflictBanner error={err} invalidate={[K.customFields]} onReload={onClose} />
      {!!err && apiErrorCode(err) && !['validation_error', 'DUPLICATE_CODE', 'VERSION_CONFLICT'].includes(apiErrorCode(err)!) && (
        <Alert tone="red" className="mb-3">
          {apiErrorMessage(err)}
        </Alert>
      )}
      <div className="space-y-5">
        <FormGrid cols={3}>
          <Field label="Label" required error={fe.label}>
            <Input value={f.label ?? ''} onChange={(e) => set({ label: e.target.value })} invalid={!!fe.label} />
          </Field>
          <Field label="Field key" required error={fe.field_key} hint={field ? 'Permanent — cannot change.' : 'snake_case; permanent after creation.'}>
            <Input value={f.field_key ?? ''} onChange={(e) => set({ field_key: e.target.value })} disabled={!!field} className="font-mono" invalid={!!fe.field_key} />
          </Field>
          <Field label="Data type" required error={fe.data_type} hint={field ? 'Permanent — cannot change.' : undefined}>
            <Select value={f.data_type} onChange={(e) => set({ data_type: e.target.value as CustomFieldType })} options={TYPES} disabled={!!field} />
          </Field>
          <Field label="Section" hint="Groups fields on the form.">
            <Input value={f.section ?? ''} onChange={(e) => set({ section: e.target.value })} />
          </Field>
          <Field label="Sort order">
            <Input type="number" value={f.sort_order ?? 100} onChange={(e) => set({ sort_order: Number(e.target.value) })} />
          </Field>
          <div className="flex items-end gap-4 pb-2">
            <Checkbox checked={!!f.required} onChange={(e) => set({ required: e.target.checked })} label="Required" />
            <Checkbox checked={!!f.active} onChange={(e) => set({ active: e.target.checked })} label="Active" />
          </div>
          <Field label="Help text" className="sm:col-span-3">
            <Input value={f.help_text ?? ''} onChange={(e) => set({ help_text: e.target.value })} />
          </Field>
        </FormGrid>

        {isChoice && (
          <Card>
            <CardHeader
              title="Options"
              actions={
                <Select
                  value={optionSource}
                  onChange={(e) => setOptionSource(e.target.value as 'inline' | 'master')}
                  options={[
                    { value: 'inline', label: 'Defined here' },
                    { value: 'master', label: 'From a master list' },
                  ]}
                  aria-label="Option source"
                  className="w-44"
                />
              }
            />
            {fe.options && <p className="mb-2 text-xs text-red-600">{fe.options}</p>}
            {optionSource === 'master' ? (
              <Field label="Master list" error={fe.options_ref}>
                <Select value={f.options_ref ?? ''} onChange={(e) => set({ options_ref: e.target.value || null })} placeholder="Select list" options={(masters.data ?? []).map((m) => ({ value: m.type, label: m.label }))} />
              </Field>
            ) : (
              <div className="space-y-2">
                {(f.options ?? []).map((o, i) => (
                  <div key={i} className="flex gap-2">
                    <Input aria-label="Option value" value={o.value} onChange={(e) => set({ options: f.options!.map((x, xi) => (xi === i ? { ...x, value: e.target.value } : x)) })} placeholder="value" className="w-32 font-mono" />
                    <Input aria-label="Option label" value={o.label} onChange={(e) => set({ options: f.options!.map((x, xi) => (xi === i ? { ...x, label: e.target.value } : x)) })} placeholder="Label" />
                    <Button size="icon" variant="ghost" aria-label="Remove option" onClick={() => set({ options: f.options!.filter((_, xi) => xi !== i) })}>
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  </div>
                ))}
                <Button size="sm" variant="outline" icon={<Plus className="h-3.5 w-3.5" />} onClick={() => set({ options: [...(f.options ?? []), { value: '', label: '' }] })}>
                  Add option
                </Button>
              </div>
            )}
          </Card>
        )}

        {['text', 'textarea', 'number', 'email', 'phone'].includes(f.data_type ?? '') && (
          <FormGrid cols={3}>
            {f.data_type === 'number' ? (
              <>
                <Field label="Minimum">
                  <Input type="number" value={f.validation?.min ?? ''} onChange={(e) => set({ validation: { ...f.validation, min: e.target.value === '' ? null : Number(e.target.value) } })} />
                </Field>
                <Field label="Maximum" error={fe['validation.max']}>
                  <Input type="number" value={f.validation?.max ?? ''} onChange={(e) => set({ validation: { ...f.validation, max: e.target.value === '' ? null : Number(e.target.value) } })} />
                </Field>
              </>
            ) : (
              <>
                <Field label="Max length">
                  <Input type="number" value={f.validation?.max_length ?? ''} onChange={(e) => set({ validation: { ...f.validation, max_length: e.target.value === '' ? null : Number(e.target.value) } })} />
                </Field>
                <Field label="Pattern (regular expression)" error={fe['validation.regex']} className="sm:col-span-2">
                  <Input value={f.validation?.regex ?? ''} onChange={(e) => set({ validation: { ...f.validation, regex: e.target.value || null } })} className="font-mono" placeholder="^[A-Z]-[0-9]{1,4}$" />
                </Field>
              </>
            )}
          </FormGrid>
        )}

        <FormGrid>
          <Field label="Visible to roles" hint="None selected = everyone who can open the form.">
            <div className="grid grid-cols-2 gap-1 rounded-lg border border-slate-200 p-2">
              {ROLE_OPTIONS.map((r) => (
                <Checkbox key={r.value} checked={(f.visible_roles ?? []).includes(r.value)} onChange={(e) => toggleRole('visible_roles', r.value, e.target.checked)} label={r.label} />
              ))}
            </div>
          </Field>
          <Field label="Editable by roles" hint="None selected = anyone who can see it may edit.">
            <div className="grid grid-cols-2 gap-1 rounded-lg border border-slate-200 p-2">
              {ROLE_OPTIONS.map((r) => (
                <Checkbox key={r.value} checked={(f.editable_roles ?? []).includes(r.value)} onChange={(e) => toggleRole('editable_roles', r.value, e.target.checked)} label={r.label} />
              ))}
            </div>
          </Field>
        </FormGrid>
        <p className="text-xs text-ink-muted">Applies to: {titleCase(entity)}. Values are stored in the record's extension data and validated server-side.</p>
      </div>
    </Modal>
  );
}
