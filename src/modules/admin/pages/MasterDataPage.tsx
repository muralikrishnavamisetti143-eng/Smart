import { useState } from 'react';
import { useParams } from 'react-router-dom';
import { useForm } from 'react-hook-form';
import { ArrowDown, ArrowUp, Database, Pencil, Plus, Power, Trash2 } from 'lucide-react';
import {
  Alert,
  Badge,
  Button,
  Card,
  Checkbox,
  ConfirmDialog,
  DataTable,
  EmptyState,
  ErrorState,
  Field,
  FilterBar,
  FormGrid,
  Input,
  Modal,
  PageHeader,
  SearchInput,
  Select,
  Textarea,
  type Column,
} from '@/components/ui';
import { apiErrorCode, apiErrorMessage } from '@/lib/http';
import { formatDate } from '@/lib/utils';
import { fieldErrorsOf, K, masterApi, useAdminMutation, useMasterTypes, useMasterValues } from '../api';
import { ActiveBadge, AdminCrumbs, ConflictBanner, today } from '../components/common';
import type { MasterType, MasterValue } from '../types';

export default function MasterDataPage() {
  const { type = '' } = useParams();
  const types = useMasterTypes();
  const meta = types.data?.find((t) => t.type === type);
  const [q, setQ] = useState('');
  const [active, setActive] = useState('');
  const { data, isLoading, error, refetch } = useMasterValues(type, { q: q || undefined, active: active || undefined });
  const [edit, setEdit] = useState<MasterValue | 'new' | null>(null);
  const [toggle, setToggle] = useState<MasterValue | null>(null);
  const [remove, setRemove] = useState<MasterValue | null>(null);
  const [refBlocked, setRefBlocked] = useState<{ v: MasterValue; msg: string } | null>(null);
  const inv = [K.masters];

  const toggleM = useAdminMutation((v: MasterValue) => masterApi.update(type, v.id, { active: !v.active, version: v.version }), {
    invalidate: inv,
    success: (_, v) => `${v.label} ${v.active ? 'deactivated' : 'reactivated'}`,
    onSuccess: () => {
      setToggle(null);
      setRefBlocked(null);
    },
  });
  const reorder = useAdminMutation((p: { v: MasterValue; sort_order: number }) => masterApi.update(type, p.v.id, { sort_order: p.sort_order, version: p.v.version }), { invalidate: inv });
  const removeM = useAdminMutation((v: MasterValue) => masterApi.remove(type, v.id), {
    invalidate: inv,
    success: 'Value deleted',
    quietCodes: ['REFERENCED_CANNOT_DELETE'],
    onSuccess: () => setRemove(null),
    onError: (e) => {
      if (apiErrorCode(e) === 'REFERENCED_CANNOT_DELETE' && remove) {
        setRefBlocked({ v: remove, msg: apiErrorMessage(e) });
        setRemove(null);
      }
    },
  });

  const rows = data?.items ?? [];
  const move = (v: MasterValue, dir: -1 | 1) => {
    const idx = rows.findIndex((r) => r.id === v.id);
    const other = rows[idx + dir];
    if (!other) return;
    reorder.mutate({ v, sort_order: other.sort_order + dir });
  };

  if (types.isSuccess && !meta) {
    return (
      <Card>
        <ErrorState message={`Unknown master list "${type}".`} />
      </Card>
    );
  }

  const columns: Column<MasterValue>[] = [
    {
      key: 'order',
      header: 'Order',
      cell: (v) => (
        <div className="flex items-center gap-0.5">
          <span className="w-8 text-xs tabular-nums text-ink-muted">{v.sort_order}</span>
          <Button size="icon" variant="ghost" className="h-7 w-7" aria-label={`Move ${v.label} up`} onClick={() => move(v, -1)} disabled={reorder.isPending}>
            <ArrowUp className="h-3.5 w-3.5" />
          </Button>
          <Button size="icon" variant="ghost" className="h-7 w-7" aria-label={`Move ${v.label} down`} onClick={() => move(v, 1)} disabled={reorder.isPending}>
            <ArrowDown className="h-3.5 w-3.5" />
          </Button>
        </div>
      ),
    },
    { key: 'code', header: 'Code', cell: (v) => <span className="font-mono text-xs font-semibold text-ink">{v.code}</span> },
    {
      key: 'label',
      header: 'Label',
      cell: (v) => (
        <div>
          <p className="font-medium text-ink">{v.label}</p>
          {v.description && <p className="text-xs text-ink-muted">{v.description}</p>}
        </div>
      ),
    },
    {
      key: 'attrs',
      header: 'Attributes',
      cell: (v) => (
        <div className="flex flex-wrap gap-1">
          {(meta?.attributes ?? []).map((a) => {
            const val = v.attributes[a.key];
            if (val === undefined || val === null || val === '') return null;
            return (
              <Badge key={a.key} tone="gray">
                {a.label}: {typeof val === 'boolean' ? (val ? 'Yes' : 'No') : String(val)}
              </Badge>
            );
          })}
        </div>
      ),
    },
    {
      key: 'eff',
      header: 'Effective',
      cell: (v) => (
        <span className="text-xs">
          {formatDate(v.effective_from)} → {v.effective_to ? formatDate(v.effective_to) : 'open'}
        </span>
      ),
    },
    { key: 'used', header: 'In use', align: 'right', cell: (v) => (v.in_use_count ? <Badge tone="blue">{v.in_use_count}</Badge> : <span className="text-ink-muted">0</span>) },
    { key: 'status', header: 'Status', cell: (v) => <ActiveBadge active={v.active} /> },
    {
      key: 'a',
      header: <span className="sr-only">Actions</span>,
      align: 'right',
      cell: (v) => (
        <div className="flex justify-end gap-1">
          <Button size="sm" variant="ghost" icon={<Pencil className="h-3.5 w-3.5" />} onClick={() => setEdit(v)}>
            Edit
          </Button>
          <Button size="sm" variant="ghost" icon={<Power className="h-3.5 w-3.5" />} onClick={() => setToggle(v)}>
            {v.active ? 'Deactivate' : 'Activate'}
          </Button>
          <Button size="icon" variant="ghost" aria-label={`Delete ${v.label}`} title={v.in_use_count ? 'In use — deactivate instead' : 'Delete'} onClick={() => setRemove(v)}>
            <Trash2 className="h-4 w-4 text-red-600" />
          </Button>
        </div>
      ),
    },
  ];

  return (
    <div>
      <PageHeader
        breadcrumbs={<AdminCrumbs items={[{ label: 'Master data', to: '/admin/master' }, { label: meta?.label ?? type }]} />}
        title={meta?.label ?? 'Master list'}
        subtitle={meta ? `${meta.description} Used by ${meta.owner_module}.` : undefined}
        actions={
          <Button icon={<Plus className="h-4 w-4" />} onClick={() => setEdit('new')} disabled={!meta}>
            Add value
          </Button>
        }
      />
      <FilterBar>
        <SearchInput value={q} onChange={setQ} placeholder="Search code or label" className="w-60" />
        <Select
          value={active}
          onChange={(e) => setActive(e.target.value)}
          placeholder="Active & inactive"
          options={[
            { value: 'true', label: 'Active only' },
            { value: 'false', label: 'Inactive only' },
          ]}
          aria-label="Active filter"
        />
      </FilterBar>
      {refBlocked && (
        <Alert tone="amber" title="Cannot delete — value is referenced" className="mb-4">
          <div className="flex flex-wrap items-center gap-3">
            <span>{refBlocked.msg}</span>
            {refBlocked.v.active && (
              <Button size="sm" variant="outline" loading={toggleM.isPending} onClick={() => toggleM.mutate(refBlocked.v)}>
                Deactivate instead
              </Button>
            )}
            <Button size="sm" variant="ghost" onClick={() => setRefBlocked(null)}>
              Dismiss
            </Button>
          </div>
        </Alert>
      )}
      <DataTable
        columns={columns}
        rows={rows}
        rowKey={(v) => v.id}
        loading={isLoading || types.isLoading}
        error={error ? apiErrorMessage(error) : null}
        onRetry={() => refetch()}
        empty={<EmptyState icon={Database} title={q || active ? 'No values match' : 'No values yet'} action={<Button onClick={() => setEdit('new')}>Add value</Button>} />}
      />
      {edit && meta && <ValueModal meta={meta} value={edit === 'new' ? null : edit} nextOrder={(rows[rows.length - 1]?.sort_order ?? 0) + 10} onClose={() => setEdit(null)} />}
      <ConfirmDialog
        open={!!toggle}
        onClose={() => setToggle(null)}
        loading={toggleM.isPending}
        onConfirm={() => toggle && toggleM.mutate(toggle)}
        tone={toggle?.active ? 'danger' : 'success'}
        confirmLabel={toggle?.active ? 'Deactivate' : 'Reactivate'}
        title={toggle?.active ? `Deactivate ${toggle?.label}?` : `Reactivate ${toggle?.label}?`}
        message={
          toggle?.active ? (
            <div className="space-y-2">
              <p>
                {toggle.in_use_count
                  ? `${toggle.in_use_count} existing record(s) use this value. They keep it, but it will no longer be offered for new records in ${meta?.owner_module ?? 'other modules'}.`
                  : 'No records use this value. It will no longer be offered for new records.'}
              </p>
              <p className="text-xs text-ink-muted">You can reactivate it later.</p>
            </div>
          ) : (
            'It becomes selectable again across modules.'
          )
        }
      />
      <ConfirmDialog
        open={!!remove}
        onClose={() => setRemove(null)}
        loading={removeM.isPending}
        onConfirm={() => remove && removeM.mutate(remove)}
        tone="danger"
        confirmLabel="Delete permanently"
        title={`Delete ${remove?.label}?`}
        message={remove?.in_use_count ? 'This value is referenced by existing records — the server will refuse deletion. Deactivate it instead.' : 'This value has never been used. Deleting removes it permanently.'}
      />
    </div>
  );
}

interface ValueForm {
  code: string;
  label: string;
  description: string;
  sort_order: number;
  effective_from: string;
  effective_to: string;
  active: boolean;
  attributes: Record<string, string | number | boolean>;
}

function ValueModal({ meta, value, nextOrder, onClose }: { meta: MasterType; value: MasterValue | null; nextOrder: number; onClose: () => void }) {
  const [err, setErr] = useState<unknown>(null);
  const {
    register,
    handleSubmit,
    setError,
    formState: { errors },
  } = useForm<ValueForm>({
    defaultValues: {
      code: value?.code ?? '',
      label: value?.label ?? '',
      description: value?.description ?? '',
      sort_order: value?.sort_order ?? nextOrder,
      effective_from: value?.effective_from ?? today(),
      effective_to: value?.effective_to ?? '',
      active: value?.active ?? true,
      attributes: Object.fromEntries(meta.attributes.map((a) => [a.key, (value?.attributes[a.key] ?? (a.type === 'boolean' ? false : '')) as string | number | boolean])),
    },
  });

  const save = useAdminMutation(
    (v: ValueForm) => {
      const attributes: MasterValue['attributes'] = {};
      meta.attributes.forEach((a) => {
        const raw = v.attributes[a.key];
        attributes[a.key] = a.type === 'number' ? (raw === '' || raw === undefined ? null : Number(raw)) : a.type === 'boolean' ? !!raw : String(raw ?? '');
      });
      const body = { ...v, sort_order: Number(v.sort_order), effective_to: v.effective_to || null, description: v.description || null, attributes };
      return value ? masterApi.update(meta.type, value.id, { ...body, version: value.version }) : masterApi.create(meta.type, body);
    },
    {
      invalidate: [K.masters],
      success: value ? 'Value updated' : 'Value added — available across modules now',
      quietCodes: ['DUPLICATE_CODE', 'validation_error', 'REFERENCED_CANNOT_CHANGE_CODE'],
      onSuccess: onClose,
      onError: (e) => {
        setErr(e);
        Object.entries(fieldErrorsOf(e)).forEach(([k, m]) => setError(k as keyof ValueForm, { message: m }));
        if (apiErrorCode(e) === 'DUPLICATE_CODE') setError('code', { message: 'This code already exists in this list' });
        if (apiErrorCode(e) === 'REFERENCED_CANNOT_CHANGE_CODE') setError('code', { message: apiErrorMessage(e) });
      },
    },
  );

  return (
    <Modal
      open
      onClose={onClose}
      size="lg"
      title={value ? `Edit ${value.label}` : `Add to ${meta.label}`}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button loading={save.isPending} onClick={handleSubmit((v) => save.mutate(v))}>
            Save
          </Button>
        </>
      }
    >
      <ConflictBanner error={err} invalidate={[K.masters]} onReload={onClose} />
      <FormGrid>
        <Field label="Code" required error={errors.code?.message} hint={value?.in_use_count ? 'Locked — value is in use.' : 'Unique within this list.'}>
          <Input
            {...register('code', { required: 'Required', pattern: { value: /^[A-Za-z0-9][A-Za-z0-9_-]{0,23}$/, message: '1–24 letters, digits, - or _' }, setValueAs: (s: string) => s.toUpperCase() })}
            invalid={!!errors.code}
            disabled={!!value?.in_use_count}
          />
        </Field>
        <Field label="Label" required error={errors.label?.message}>
          <Input {...register('label', { required: 'Required' })} invalid={!!errors.label} />
        </Field>
        <Field label="Description" className="sm:col-span-2">
          <Textarea {...register('description')} rows={2} />
        </Field>
        <Field label="Effective from" required error={errors.effective_from?.message}>
          <Input type="date" {...register('effective_from', { required: 'Required' })} invalid={!!errors.effective_from} />
        </Field>
        <Field label="Effective to" error={errors.effective_to?.message} hint="Leave blank for open-ended.">
          <Input type="date" {...register('effective_to')} />
        </Field>
        <Field label="Sort order">
          <Input type="number" {...register('sort_order')} />
        </Field>
        <div className="flex items-end pb-2">
          <Checkbox {...register('active')} label="Active (offered for new records)" />
        </div>
        {meta.attributes.map((a) =>
          a.type === 'boolean' ? (
            <div key={a.key} className="flex items-end pb-2">
              <Checkbox {...register(`attributes.${a.key}` as const)} label={a.label} />
            </div>
          ) : (
            <Field key={a.key} label={a.label}>
              <Input type={a.type === 'number' ? 'number' : 'text'} {...register(`attributes.${a.key}` as const)} />
            </Field>
          ),
        )}
      </FormGrid>
    </Modal>
  );
}
