import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Info, Plus, Trash2, UserPlus } from 'lucide-react';
import { Alert, Badge, Button, Checkbox, DataTable, Drawer, EmptyState, Field, FilterBar, Input, Modal, PageHeader, SearchInput, Textarea, type Column } from '@/components/ui';
import { usePermissions } from '@/auth/store';
import { apiErrorCode, apiErrorMessage } from '@/lib/http';
import { cn, formatDate } from '@/lib/utils';
import { useAddMembers, useBatchCandidates, useBatches, useBatchMembers, useRemoveMember, useSaveBatch, type Batch } from '../batches';

/** On/off switch for a batch. */
function Switch({ on, label, onChange, disabled }: { on: boolean; label: string; onChange: () => void; disabled?: boolean }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      disabled={disabled}
      onClick={(e) => {
        e.stopPropagation();
        onChange();
      }}
      className={cn('relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors disabled:opacity-50', on ? 'bg-brand-600' : 'bg-slate-300')}
    >
      <span className={cn('inline-block h-4 w-4 rounded-full bg-white shadow transition-transform', on ? 'translate-x-6' : 'translate-x-1')} />
    </button>
  );
}

/** Payroll batches: groups of employees whose salary is run together (Company Settings → Payroll). */
export default function BatchesPage() {
  const { can } = usePermissions();
  const manage = can('payroll.structure.manage');
  const batches = useBatches();
  const save = useSaveBatch();
  const [q, setQ] = useState('');
  const [info, setInfo] = useState(false);
  const [editing, setEditing] = useState<Batch | 'new' | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const rows = (batches.data ?? []).filter((b) => !q || b.name.toLowerCase().includes(q.toLowerCase()));
  const current = batches.data?.find((b) => b.id === open) ?? null;

  const cols: Column<Batch>[] = [
    { key: 'name', header: 'Batch name', cell: (b) => <span className="font-medium text-brand-700">{b.name}</span> },
    { key: 'n', header: 'Number of employees', cell: (b) => b.employee_count },
    { key: 'last', header: 'Last payroll run', cell: (b) => (b.last_run ? <span>{b.last_run.period_label} <span className="text-xs text-ink-muted">({b.last_run.status.replace(/_/g, ' ')})</span></span> : <span className="text-ink-muted">Never</span>) },
    { key: 'created', header: 'Created at', cell: (b) => formatDate(b.created_at, 'DD-MM-YYYY') },
    { key: 'status', header: 'Status', cell: (b) => (b.active ? 'Active' : <span className="text-ink-muted">Inactive</span>) },
    {
      key: 'a',
      header: 'Action',
      cell: (b) => <Switch on={b.active} label={`${b.active ? 'Switch off' : 'Switch on'} ${b.name}`} disabled={!manage || save.isPending} onChange={() => save.mutate({ id: b.id, active: !b.active })} />,
    },
  ];

  return (
    <div>
      <PageHeader
        title="Payroll batches"
        subtitle="Put employees into batches, for example full time and part time. Each batch runs its payroll on its own."
        actions={
          <>
            <Button variant="ghost" icon={<Info className="h-4 w-4" />} onClick={() => setInfo(!info)}>
              Info
            </Button>
            {manage && (
              <Button icon={<Plus className="h-4 w-4" />} onClick={() => setEditing('new')}>
                Add batch
              </Button>
            )}
          </>
        }
      />
      {info && (
        <Alert tone="blue" className="mb-4" title="How batches work">
          1. Add a batch. 2. Click the batch and add its employees. Each employee can be in one batch only. 3. Open Payroll → Run payroll, choose the batch and the month. Switch a batch off to stop running payroll for it; its employees stay in it.
        </Alert>
      )}
      <FilterBar>
        <SearchInput value={q} onChange={setQ} placeholder="Search" className="w-72" />
        <span className="ml-auto text-sm text-ink-muted">Total records: {rows.length}</span>
      </FilterBar>
      <DataTable
        columns={cols}
        rows={rows}
        rowKey={(b) => b.id}
        loading={batches.isLoading}
        error={batches.error ? apiErrorMessage(batches.error) : null}
        onRetry={batches.refetch}
        onRowClick={(b) => setOpen(b.id)}
        empty={<EmptyState title="No batches yet" description="Add a batch, then add its employees." action={manage ? <Button onClick={() => setEditing('new')}>Add batch</Button> : undefined} />}
      />
      {editing && <BatchModal batch={editing === 'new' ? null : editing} onClose={() => setEditing(null)} onSaved={(b) => (editing === 'new' ? setOpen(b.id) : undefined)} />}
      <MembersDrawer batch={current} manage={manage} onClose={() => setOpen(null)} onEdit={() => current && setEditing(current)} />
    </div>
  );
}

function BatchModal({ batch, onClose, onSaved }: { batch: Batch | null; onClose: () => void; onSaved: (b: Batch) => void }) {
  const save = useSaveBatch();
  const [name, setName] = useState(batch?.name ?? '');
  const [description, setDescription] = useState(batch?.description ?? '');
  const err = save.error;
  const submit = () =>
    save.mutate(
      { id: batch?.id, name: name.trim(), description: description.trim() || null },
      {
        onSuccess: (b) => {
          onSaved(b);
          onClose();
        },
      },
    );
  return (
    <Modal
      open
      onClose={onClose}
      title={batch ? `Edit ${batch.name}` : 'Add batch'}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button loading={save.isPending} disabled={name.trim().length < 2} onClick={submit}>
            Save
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <Field label="Batch name" required error={apiErrorCode(err) === 'DUPLICATE_NAME' ? 'A batch with this name already exists' : undefined}>
          <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={60} placeholder="For example: Full time batch" autoFocus />
        </Field>
        <Field label="Description">
          <Textarea value={description} onChange={(e) => setDescription(e.target.value)} rows={2} maxLength={200} />
        </Field>
        {err && apiErrorCode(err) !== 'DUPLICATE_NAME' && <Alert tone="red">{apiErrorMessage(err)}</Alert>}
      </div>
    </Modal>
  );
}

function MembersDrawer({ batch, manage, onClose, onEdit }: { batch: Batch | null; manage: boolean; onClose: () => void; onEdit: () => void }) {
  const members = useBatchMembers(batch?.id ?? null);
  const remove = useRemoveMember(batch?.id ?? '');
  const [adding, setAdding] = useState(false);
  return (
    <Drawer
      open={!!batch}
      onClose={() => {
        setAdding(false);
        onClose();
      }}
      width="lg"
      title={batch ? `${batch.name} · ${batch.employee_count} employee(s)` : ''}
      footer={
        manage && batch ? (
          <>
            <Button variant="outline" onClick={onEdit}>
              Rename
            </Button>
            <Button icon={<UserPlus className="h-4 w-4" />} onClick={() => setAdding(true)}>
              Add employees
            </Button>
          </>
        ) : undefined
      }
    >
      {batch && adding ? (
        <AddEmployees batchId={batch.id} onDone={() => setAdding(false)} />
      ) : (
        <>
          {batch?.description && <p className="mb-3 text-sm text-ink-muted">{batch.description}</p>}
          {members.data && !members.data.length && <EmptyState title="No employees in this batch" description="Press Add employees to put people in this batch." />}
          <ul className="divide-y divide-slate-100">
            {(members.data ?? []).map((m) => (
              <li key={m.employee_id} className="flex items-center justify-between gap-3 py-2.5">
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium text-ink">{m.employee.name}</p>
                  <p className="text-xs text-ink-muted">
                    {m.employee.employee_code} · {m.employee.designation ?? m.employee.department ?? ''}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  {!m.has_salary && (
                    <Link to={`/payroll/employees/${m.employee_id}/salary`} className="text-xs font-medium text-amber-700 underline">
                      No salary set
                    </Link>
                  )}
                  {manage && (
                    <Button size="sm" variant="ghost" aria-label={`Remove ${m.employee.name}`} icon={<Trash2 className="h-4 w-4 text-red-600" />} loading={remove.isPending && remove.variables === m.employee_id} onClick={() => remove.mutate(m.employee_id)} />
                  )}
                </div>
              </li>
            ))}
          </ul>
        </>
      )}
    </Drawer>
  );
}

function AddEmployees({ batchId, onDone }: { batchId: string; onDone: () => void }) {
  const [q, setQ] = useState('');
  const cands = useBatchCandidates(q, true);
  const add = useAddMembers(batchId);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const rows = useMemo(() => (cands.data ?? []).filter((c) => c.batch_id !== batchId), [cands.data, batchId]);
  const moving = rows.filter((c) => picked.has(c.employee_id) && c.batch_id);
  const toggle = (id: string) => {
    const n = new Set(picked);
    if (n.has(id)) n.delete(id);
    else n.add(id);
    setPicked(n);
  };
  return (
    <div>
      <SearchInput value={q} onChange={setQ} placeholder="Search by name or code" className="mb-3 w-full" />
      <ul className="max-h-[55vh] divide-y divide-slate-100 overflow-y-auto rounded-lg border border-slate-200">
        {rows.map((c) => (
          <li key={c.employee_id} className="px-3 py-2">
            <Checkbox
              checked={picked.has(c.employee_id)}
              onChange={() => toggle(c.employee_id)}
              label={
                <span className="flex flex-wrap items-center gap-2">
                  <span className="font-medium text-ink">{c.employee.name}</span>
                  <span className="text-xs text-ink-muted">{c.employee.employee_code}</span>
                  {c.batch_name && <Badge tone="amber">In {c.batch_name}</Badge>}
                </span>
              }
            />
          </li>
        ))}
        {cands.data && !rows.length && <li className="px-3 py-6 text-center text-sm text-ink-muted">Nobody found</li>}
      </ul>
      {moving.length > 0 && (
        <Alert tone="amber" className="mt-3">
          {moving.length} selected employee(s) will be moved from their current batch into this one.
        </Alert>
      )}
      {add.error && <Alert tone="red" className="mt-3">{apiErrorMessage(add.error)}</Alert>}
      <div className="mt-3 flex justify-end gap-2">
        <Button variant="outline" onClick={onDone}>
          Back
        </Button>
        <Button disabled={!picked.size} loading={add.isPending} onClick={() => add.mutate({ employee_ids: [...picked], move: moving.length > 0 }, { onSuccess: onDone })}>
          Add {picked.size || ''} selected
        </Button>
      </div>
    </div>
  );
}
