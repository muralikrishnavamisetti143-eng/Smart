import { useMemo, useState } from 'react';
import { ArrowDown, ArrowUp, Pencil, Plus, Trash2 } from 'lucide-react';
import { Alert, Badge, Button, ConfirmDialog, DataTable, EmptyState, Field, FormGrid, Input, Modal, Select, Textarea, type Column } from '@/components/ui';
import { usePermissions } from '@/auth/store';
import { apiErrorMessage } from '@/lib/http';
import { SettingsToolbar } from './parts';
import { useActiveShifts, useDeleteRotation, useRotations, useSaveRotation, useShiftAssignments, type Rotation } from './shiftsApi';

const INFO = (
  <>
    A rotation is a repeating list of shifts. With &quot;Repeats every week&quot;, each step lasts a whole week (for example one week morning, one week night, one week off). With
    &quot;every day&quot;, each step is one day. Give a rotation to employees in <b>Employee shifts</b> with the date it starts; attendance then knows each person&apos;s shift on
    days without a roster entry.
  </>
);

/** Preview line like "Week 1: Morning → Week 2: Night → Week 3: Off → repeat". */
function rotationPreview(seq: string[], unit: 'day' | 'week', nameOf: (code: string) => string) {
  if (!seq.length) return '';
  const u = unit === 'week' ? 'Week' : 'Day';
  return `${seq.map((c, i) => `${u} ${i + 1}: ${c === 'OFF' ? 'Off' : nameOf(c)}`).join(' → ')} → repeat`;
}

/** Company Settings → Rotational shifts. */
export default function RotationalShiftsPage() {
  const { can } = usePermissions();
  const manage = can('shift.manage');
  const rotations = useRotations();
  const shifts = useActiveShifts();
  const assignments = useShiftAssignments({}, manage);
  const del = useDeleteRotation();
  const [q, setQ] = useState('');
  const [info, setInfo] = useState(false);
  const [editing, setEditing] = useState<Rotation | 'new' | null>(null);
  const [deleting, setDeleting] = useState<Rotation | null>(null);
  const nameOf = (c: string) => shifts.data?.find((s) => s.code === c)?.name ?? c;

  const counts = useMemo(() => {
    const m = new Map<string, number>();
    (assignments.data ?? []).forEach((a) => a.mode === 'rotational' && a.rotation_id && m.set(a.rotation_id, (m.get(a.rotation_id) ?? 0) + 1));
    return m;
  }, [assignments.data]);

  const rows = (rotations.data ?? []).filter((r) => !q.trim() || r.name.toLowerCase().includes(q.trim().toLowerCase()));

  const cols: Column<Rotation>[] = [
    { key: 'name', header: 'Name', cell: (r) => <span className="font-medium text-ink">{r.name}</span> },
    {
      key: 'steps',
      header: 'Steps',
      cell: (r) => (
        <div className="flex max-w-md flex-wrap gap-1">
          {r.sequence.map((c, i) => (
            <Badge key={i} tone={c === 'OFF' ? 'gray' : 'blue'}>
              {c === 'OFF' ? 'Off' : nameOf(c)}
            </Badge>
          ))}
        </div>
      ),
    },
    { key: 'unit', header: 'Repeats', cell: (r) => ((r.unit ?? 'day') === 'week' ? 'Weekly' : 'Daily') },
    ...(manage ? [{ key: 'n', header: 'Employees', align: 'center' as const, cell: (r: Rotation) => (assignments.data ? counts.get(r.id) ?? 0 : '—') }] : []),
    {
      key: 'a',
      header: 'Action',
      cell: (r) =>
        manage ? (
          <div className="flex gap-1">
            <Button size="icon" variant="ghost" aria-label={`Edit ${r.name}`} onClick={() => setEditing(r)}>
              <Pencil className="h-4 w-4" />
            </Button>
            <Button size="icon" variant="ghost" aria-label={`Delete ${r.name}`} onClick={() => setDeleting(r)}>
              <Trash2 className="h-4 w-4 text-red-600" />
            </Button>
          </div>
        ) : (
          '—'
        ),
    },
  ];

  return (
    <div>
      <SettingsToolbar
        title="Rotational shifts"
        subtitle="Shift patterns that repeat, for example one week morning and one week night."
        onAdd={manage ? () => setEditing('new') : undefined}
        info={INFO}
        infoOpen={info}
        onInfo={() => setInfo(!info)}
        search={q}
        onSearch={setQ}
      />
      {del.error && (
        <Alert tone="red" className="mb-3">
          {apiErrorMessage(del.error)}
        </Alert>
      )}
      <DataTable
        columns={cols}
        rows={rows}
        rowKey={(r) => r.id}
        loading={rotations.isLoading}
        error={rotations.error ? apiErrorMessage(rotations.error) : null}
        onRetry={rotations.refetch}
        empty={<EmptyState title="No rotations yet" description="Add a rotation, then give it to employees." action={manage ? <Button onClick={() => setEditing('new')}>Add rotation</Button> : undefined} />}
      />
      {editing && <RotationModal rotation={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
      <ConfirmDialog
        open={!!deleting}
        onClose={() => setDeleting(null)}
        tone="danger"
        loading={del.isPending}
        title="Delete rotation?"
        message={`"${deleting?.name}" will no longer be available.${deleting && counts.get(deleting.id) ? ` ${counts.get(deleting.id)} employee(s) on it will fall back to the company default shift.` : ''}`}
        confirmLabel="Delete"
        onConfirm={() => deleting && del.mutate(deleting.id, { onSettled: () => setDeleting(null) })}
      />
    </div>
  );
}

function RotationModal({ rotation, onClose }: { rotation: Rotation | null; onClose: () => void }) {
  const shifts = useActiveShifts();
  const save = useSaveRotation();
  const [name, setName] = useState(rotation?.name ?? '');
  const [desc, setDesc] = useState(rotation?.description ?? '');
  const [unit, setUnit] = useState<'day' | 'week'>(rotation?.unit ?? (rotation ? 'day' : 'week'));
  const [seq, setSeq] = useState<string[]>(rotation?.sequence ?? []);
  const [err, setErr] = useState<string | null>(null);
  const opts = [...(shifts.data ?? []).map((s) => ({ value: s.code, label: `${s.name} (${s.code})` })), { value: 'OFF', label: 'Off' }];
  const nameOf = (c: string) => shifts.data?.find((s) => s.code === c)?.name ?? c;
  const u = unit === 'week' ? 'Week' : 'Day';

  const move = (i: number, d: -1 | 1) => {
    const n = [...seq];
    [n[i], n[i + d]] = [n[i + d], n[i]];
    setSeq(n);
  };

  const submit = () => {
    setErr(null);
    if (name.trim().length < 2) return setErr('Enter a name');
    if (!seq.length) return setErr('Add at least one step');
    if (seq.some((c) => !c)) return setErr('Choose a shift or Off for every step');
    save.mutate({ id: rotation?.id, data: { name: name.trim(), sequence: seq, unit, description: desc.trim() || null } }, { onSuccess: onClose, onError: (e) => setErr(apiErrorMessage(e)) });
  };

  return (
    <Modal
      open
      onClose={onClose}
      size="lg"
      title={rotation ? `Edit ${rotation.name}` : 'Add rotation'}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button loading={save.isPending} onClick={submit}>
            Save
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        {err && <Alert tone="red">{err}</Alert>}
        <FormGrid>
          <Field label="Name" required>
            <Input value={name} maxLength={60} onChange={(e) => setName(e.target.value)} placeholder="For example: Morning–Night weekly" autoFocus />
          </Field>
          <Field label="Repeats every" required>
            <Select
              value={unit}
              onChange={(e) => setUnit(e.target.value as 'day' | 'week')}
              options={[
                { value: 'week', label: 'Week (each step is one week)' },
                { value: 'day', label: 'Day (each step is one day)' },
              ]}
            />
          </Field>
        </FormGrid>
        <div>
          <p className="mb-1.5 text-xs font-medium text-ink-soft">Steps (in order)</p>
          <ol className="space-y-2">
            {seq.map((c, i) => (
              <li key={i} className="flex items-center gap-2">
                <span className="w-16 shrink-0 text-xs font-medium text-ink-muted">
                  {u} {i + 1}
                </span>
                <Select
                  className="min-w-0 flex-1"
                  value={c}
                  placeholder="Choose…"
                  aria-label={`${u} ${i + 1} shift`}
                  onChange={(e) => setSeq(seq.map((x, j) => (j === i ? e.target.value : x)))}
                  options={opts}
                />
                <Button size="icon" variant="ghost" aria-label="Move up" disabled={i === 0} onClick={() => move(i, -1)}>
                  <ArrowUp className="h-4 w-4" />
                </Button>
                <Button size="icon" variant="ghost" aria-label="Move down" disabled={i === seq.length - 1} onClick={() => move(i, 1)}>
                  <ArrowDown className="h-4 w-4" />
                </Button>
                <Button size="icon" variant="ghost" aria-label={`Remove ${u.toLowerCase()} ${i + 1}`} onClick={() => setSeq(seq.filter((_, j) => j !== i))}>
                  <Trash2 className="h-4 w-4 text-red-600" />
                </Button>
              </li>
            ))}
          </ol>
          <Button size="sm" variant="outline" className="mt-2" icon={<Plus className="h-4 w-4" />} onClick={() => setSeq([...seq, shifts.data?.[0]?.code ?? 'OFF'])}>
            Add step
          </Button>
          {!shifts.isLoading && !shifts.data?.length && <p className="mt-2 text-xs text-amber-700">No active shifts yet. Add shifts first.</p>}
        </div>
        {seq.length > 0 && seq.every(Boolean) && (
          <div className="rounded-lg bg-slate-50 p-3 text-sm text-ink-soft">
            <span className="font-medium text-ink">Preview: </span>
            {rotationPreview(seq, unit, nameOf)}
          </div>
        )}
        <Field label="Description">
          <Textarea rows={2} value={desc} onChange={(e) => setDesc(e.target.value)} maxLength={300} />
        </Field>
      </div>
    </Modal>
  );
}
