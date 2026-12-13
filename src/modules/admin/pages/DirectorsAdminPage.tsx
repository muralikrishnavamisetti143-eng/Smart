import { useState } from 'react';
import { useAuth } from '@/auth/store';
import { useNavigate } from 'react-router-dom';
import { BookUser, Eye, Pencil, Plus, Power, Trash2 } from 'lucide-react';
import {
  Alert,
  Badge,
  Button,
  Card,
  CardHeader,
  ConfirmDialog,
  DataTable,
  EmptyState,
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
  type Tone,
} from '@/components/ui';
import { apiErrorCode, apiErrorMessage } from '@/lib/http';
import { directorApi, fieldErrorsOf, K, useAdminMutation, useDirectors } from '../api';
import { ActiveBadge, AdminCrumbs, ConflictBanner } from '../components/common';
import { DIRECTOR_FIELDS, type DirectorContact, type DirectorField, type VisibilityTier } from '../types';

export const TIER_LABEL: Record<VisibilityTier, string> = { all: 'All staff', leadership: 'Leadership & HR', admin: 'Administrators only' };
export const TIER_TONE: Record<VisibilityTier, Tone> = { all: 'green', leadership: 'blue', admin: 'purple' };
export const FIELD_LABEL: Record<DirectorField, string> = {
  official_email: 'Official email',
  official_phone: 'Office phone',
  mobile: 'Mobile',
  office_location: 'Office location',
  assistant: 'Assistant / PA',
  notes: 'Notes',
};
const TIER_OPTIONS = (Object.keys(TIER_LABEL) as VisibilityTier[]).map((v) => ({ value: v, label: TIER_LABEL[v] }));

export default function DirectorsAdminPage() {
  const nav = useNavigate();
  const [q, setQ] = useState('');
  const [active, setActive] = useState('');
  const { data, isLoading, error, refetch } = useDirectors({ q: q || undefined, admin: true, active: active || undefined });
  const [edit, setEdit] = useState<DirectorContact | 'new' | null>(null);
  const [toggle, setToggle] = useState<DirectorContact | null>(null);
  const [remove, setRemove] = useState<DirectorContact | null>(null);
  const toggleM = useAdminMutation((d: DirectorContact) => directorApi.update(d.id, { active: !d.active, version: d.version }), {
    invalidate: [K.directors],
    success: (d) => (d.active ? 'Contact reactivated' : 'Contact hidden from the directory'),
    onSuccess: () => setToggle(null),
  });
  const removeM = useAdminMutation((d: DirectorContact) => directorApi.remove(d.id), { invalidate: [K.directors], success: 'Contact deleted', onSuccess: () => setRemove(null) });

  const columns: Column<DirectorContact>[] = [
    {
      key: 'name',
      header: 'Director',
      cell: (d) => (
        <div>
          <p className="font-medium text-ink">{d.name}</p>
          <p className="text-xs text-ink-muted">
            {d.designation} · {d.company}
          </p>
        </div>
      ),
    },
    { key: 'email', header: 'Official contact', cell: (d) => <div className="text-xs">{d.official_email ?? '—'}<br />{d.official_phone ?? ''}</div> },
    { key: 'vis', header: 'Entry visible to', cell: (d) => <Badge tone={TIER_TONE[d.visibility]}>{TIER_LABEL[d.visibility]}</Badge> },
    {
      key: 'fv',
      header: 'Restricted fields',
      cell: (d) => {
        const restricted = DIRECTOR_FIELDS.filter((f) => d.field_visibility[f] !== 'all');
        return <span className="text-xs text-ink-muted">{restricted.length ? restricted.map((f) => FIELD_LABEL[f]).join(', ') : 'None'}</span>;
      },
    },
    { key: 'status', header: 'Status', cell: (d) => <ActiveBadge active={d.active} /> },
    {
      key: 'a',
      header: <span className="sr-only">Actions</span>,
      align: 'right',
      cell: (d) => (
        <div className="flex justify-end gap-1">
          <Button size="sm" variant="ghost" icon={<Pencil className="h-3.5 w-3.5" />} onClick={() => setEdit(d)}>
            Edit
          </Button>
          <Button size="sm" variant="ghost" icon={<Power className="h-3.5 w-3.5" />} onClick={() => setToggle(d)}>
            {d.active ? 'Hide' : 'Show'}
          </Button>
          <Button size="icon" variant="ghost" aria-label={`Delete ${d.name}`} onClick={() => setRemove(d)}>
            <Trash2 className="h-4 w-4 text-red-600" />
          </Button>
        </div>
      ),
    },
  ];

  return (
    <div>
      <PageHeader
        breadcrumbs={<AdminCrumbs items={[{ label: 'Directors contacts' }]} />}
        title="Directors contact book"
        subtitle="Official business contacts only. Control who sees each entry and each field; staff see the directory at My Workspace → Directors directory."
        actions={
          <>
            <Button variant="outline" icon={<Eye className="h-4 w-4" />} onClick={() => nav('/directory/directors')}>
              View directory
            </Button>
            <Button icon={<Plus className="h-4 w-4" />} onClick={() => setEdit('new')}>
              Add contact
            </Button>
          </>
        }
      />
      <FilterBar>
        <SearchInput value={q} onChange={setQ} placeholder="Search name, designation, company" className="w-64" />
        <Select
          value={active}
          onChange={(e) => setActive(e.target.value)}
          placeholder="Active & hidden"
          options={[
            { value: 'true', label: 'Active only' },
            { value: 'false', label: 'Hidden only' },
          ]}
          aria-label="Active filter"
        />
      </FilterBar>
      <DataTable
        columns={columns}
        rows={data?.items}
        rowKey={(d) => d.id}
        loading={isLoading}
        error={error ? apiErrorMessage(error) : null}
        onRetry={() => refetch()}
        empty={<EmptyState icon={BookUser} title="No contacts" action={<Button onClick={() => setEdit('new')}>Add contact</Button>} />}
      />
      {edit && <DirectorModal contact={edit === 'new' ? null : edit} onClose={() => setEdit(null)} />}
      <ConfirmDialog
        open={!!toggle}
        onClose={() => setToggle(null)}
        onConfirm={() => toggle && toggleM.mutate(toggle)}
        loading={toggleM.isPending}
        title={toggle?.active ? `Hide ${toggle?.name} from the directory?` : `Show ${toggle?.name} in the directory?`}
        confirmLabel={toggle?.active ? 'Hide' : 'Show'}
        tone={toggle?.active ? 'danger' : 'success'}
        message={toggle?.active ? 'The entry is kept for records but no longer listed for staff.' : 'Staff permitted by the visibility setting will see it again.'}
      />
      <ConfirmDialog
        open={!!remove}
        onClose={() => setRemove(null)}
        onConfirm={() => remove && removeM.mutate(remove)}
        loading={removeM.isPending}
        tone="danger"
        requireReason
        title={`Delete ${remove?.name}?`}
        confirmLabel="Delete"
        message="The entry is removed permanently (the change is audited). Prefer “Hide” if the contact may return."
      />
    </div>
  );
}

function DirectorModal({ contact, onClose }: { contact: DirectorContact | null; onClose: () => void }) {
  const [d, setD] = useState<Partial<DirectorContact>>(
    contact ?? {
      name: '',
      designation: '',
      company: useAuth.getState().user?.company?.name ?? '',
      department: '',
      official_email: '',
      official_phone: '',
      mobile: '',
      office_location: '',
      assistant: '',
      notes: '',
      visibility: 'all',
      field_visibility: { official_email: 'all', official_phone: 'all', mobile: 'admin', office_location: 'all', assistant: 'leadership', notes: 'admin' },
      active: true,
      sort_order: 100,
    },
  );
  const [fe, setFe] = useState<Record<string, string>>({});
  const [err, setErr] = useState<unknown>(null);
  const set = (p: Partial<DirectorContact>) => setD((s) => ({ ...s, ...p }));
  const save = useAdminMutation(() => (contact ? directorApi.update(contact.id, { ...d, hidden_fields: undefined, version: contact.version }) : directorApi.create(d)), {
    invalidate: [K.directors],
    success: contact ? 'Contact updated' : 'Contact added',
    quietCodes: ['validation_error'],
    onSuccess: onClose,
    onError: (e) => {
      setErr(e);
      setFe(fieldErrorsOf(e));
    },
  });
  const fv = d.field_visibility!;
  const text = (k: keyof DirectorContact, label: string, required?: boolean, type = 'text') => (
    <Field label={label} required={required} error={fe[k as string]}>
      <Input type={type} value={(d[k] as string) ?? ''} onChange={(e) => set({ [k]: e.target.value } as Partial<DirectorContact>)} invalid={!!fe[k as string]} />
    </Field>
  );
  return (
    <Modal
      open
      onClose={onClose}
      size="xl"
      title={contact ? `Edit ${contact.name}` : 'Add director contact'}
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
      <ConflictBanner error={err} invalidate={[K.directors]} onReload={onClose} />
      {!!err && apiErrorCode(err) && !['validation_error', 'VERSION_CONFLICT'].includes(apiErrorCode(err)!) && (
        <Alert tone="red" className="mb-3">
          {apiErrorMessage(err)}
        </Alert>
      )}
      <Alert tone="blue" className="mb-4">
        Store official business details only. Personal numbers should stay restricted to administrators.
      </Alert>
      <div className="space-y-5">
        <FormGrid cols={3}>
          {text('name', 'Name', true)}
          {text('designation', 'Designation', true)}
          {text('company', 'Company / entity', true)}
          {text('department', 'Department / board')}
          {text('office_location', 'Office location')}
          <Field label="Sort order">
            <Input type="number" value={d.sort_order ?? 100} onChange={(e) => set({ sort_order: Number(e.target.value) })} />
          </Field>
        </FormGrid>
        <Card>
          <CardHeader title="Contact fields & visibility" subtitle="Each field can be limited to a narrower audience than the entry itself." />
          <div className="space-y-3">
            {DIRECTOR_FIELDS.filter((f) => f !== 'office_location').map((f) => (
              <div key={f} className="grid grid-cols-1 gap-2 sm:grid-cols-[1fr_200px]">
                {f === 'notes' ? (
                  <Field label={FIELD_LABEL[f]}>
                    <Textarea rows={2} value={d.notes ?? ''} onChange={(e) => set({ notes: e.target.value })} />
                  </Field>
                ) : (
                  text(f, FIELD_LABEL[f], false, f === 'official_email' ? 'email' : f === 'assistant' ? 'text' : 'tel')
                )}
                <Field label="Visible to">
                  <Select value={fv[f]} onChange={(e) => set({ field_visibility: { ...fv, [f]: e.target.value as VisibilityTier } })} options={TIER_OPTIONS} />
                </Field>
              </div>
            ))}
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-[1fr_200px]">
              <p className="self-end pb-2 text-sm text-ink-soft">Office location visibility</p>
              <Select aria-label="Office location visible to" value={fv.office_location} onChange={(e) => set({ field_visibility: { ...fv, office_location: e.target.value as VisibilityTier } })} options={TIER_OPTIONS} />
            </div>
          </div>
        </Card>
        <FormGrid>
          <Field label="Entry visible to" hint="Who can find this director in the directory at all.">
            <Select value={d.visibility} onChange={(e) => set({ visibility: e.target.value as VisibilityTier })} options={TIER_OPTIONS} />
          </Field>
        </FormGrid>
      </div>
    </Modal>
  );
}
