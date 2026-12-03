import { useEffect, useState } from 'react';
import { Pencil, Plus, Trash2, X } from 'lucide-react';
import { Alert, Badge, Button, Card, Checkbox, ConfirmDialog, EmptyState, ErrorState, Field, Input, Modal, Skeleton, Textarea } from '@/components/ui';
import { usePermissions } from '@/auth/store';
import { useDepartments } from '@/api/lookups';
import { apiErrorMessage } from '@/lib/http';
import { useDeletePattern, usePatterns, useSavePattern, useShifts } from '../api';
import type { RotationPattern } from '../types';
import { ShiftChip } from './ShiftBits';

export function RotationPatternsTab() {
  const { can } = usePermissions();
  const manage = can('roster.rules.manage');
  const q = usePatterns();
  const shifts = useShifts();
  const deps = useDepartments();
  const del = useDeletePattern();
  const [editing, setEditing] = useState<RotationPattern | 'new' | null>(null);
  const [deleting, setDeleting] = useState<RotationPattern | null>(null);
  const shiftBy = (c: string) => shifts.data?.find((s) => s.code === c);

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-ink-muted">Rotation patterns are applied from a roster's "Auto-schedule / rotation" action. Staff are staggered across the cycle.</p>
        {manage && (
          <Button icon={<Plus className="h-4 w-4" />} onClick={() => setEditing('new')}>
            New pattern
          </Button>
        )}
      </div>
      {q.isLoading && <Skeleton className="h-40 w-full" />}
      {q.isError && <ErrorState message={apiErrorMessage(q.error)} onRetry={() => q.refetch()} />}
      {q.data && q.data.length === 0 && (
        <Card>
          <EmptyState title="No rotation patterns" action={manage ? <Button onClick={() => setEditing('new')}>New pattern</Button> : undefined} />
        </Card>
      )}
      <div className="grid gap-4 lg:grid-cols-2">
        {q.data?.map((p) => (
          <Card key={p.id}>
            <div className="mb-2 flex items-start justify-between gap-2">
              <div>
                <p className="font-semibold text-ink">{p.name}</p>
                <p className="text-xs text-ink-muted">
                  {p.cycle_length}-day cycle · {p.department_scope.length ? p.department_scope.map((d) => deps.data?.find((x) => x.id === d)?.code ?? d).join(', ') : 'All departments'}
                </p>
              </div>
              {manage && (
                <div className="flex gap-1">
                  <Button size="icon" variant="ghost" aria-label="Edit pattern" onClick={() => setEditing(p)}>
                    <Pencil className="h-4 w-4" />
                  </Button>
                  <Button size="icon" variant="ghost" aria-label="Delete pattern" onClick={() => setDeleting(p)}>
                    <Trash2 className="h-4 w-4 text-red-600" />
                  </Button>
                </div>
              )}
            </div>
            {p.description && <p className="mb-2 text-sm text-ink-soft">{p.description}</p>}
            <div className="flex flex-wrap gap-1">
              {p.sequence.map((c, i) => (c === 'OFF' ? <Badge key={i}>OFF</Badge> : <ShiftChip key={i} shift={shiftBy(c)} code={c} compact />))}
            </div>
          </Card>
        ))}
      </div>
      <PatternModal pattern={editing} onClose={() => setEditing(null)} />
      <ConfirmDialog
        open={!!deleting}
        onClose={() => setDeleting(null)}
        tone="danger"
        loading={del.isPending}
        title="Delete rotation pattern?"
        message={`"${deleting?.name}" will no longer be available. Rosters already generated are not affected.`}
        confirmLabel="Delete"
        onConfirm={() => deleting && del.mutate(deleting.id, { onSuccess: () => setDeleting(null) })}
      />
    </div>
  );
}

function PatternModal({ pattern, onClose }: { pattern: RotationPattern | 'new' | null; onClose: () => void }) {
  const editing = pattern && pattern !== 'new' ? pattern : undefined;
  const shifts = useShifts('active');
  const deps = useDepartments();
  const save = useSavePattern();
  const [name, setName] = useState('');
  const [desc, setDesc] = useState('');
  const [seq, setSeq] = useState<string[]>([]);
  const [scope, setScope] = useState<string[]>([]);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    if (pattern) {
      setName(editing?.name ?? '');
      setDesc(editing?.description ?? '');
      setSeq(editing?.sequence ?? []);
      setScope(editing?.department_scope ?? []);
      setErr(null);
    }
  }, [pattern, editing]);
  const shiftBy = (c: string) => shifts.data?.find((s) => s.code === c);
  const submit = () => {
    setErr(null);
    if (!name.trim()) return setErr('Name is required');
    if (seq.length < 2) return setErr('Add at least two steps');
    if (!seq.includes('OFF')) return setErr('Include at least one OFF day so staff get a weekly rest');
    save.mutate({ id: editing?.id, data: { name, description: desc, sequence: seq, department_scope: scope } }, { onSuccess: onClose, onError: (e) => setErr(apiErrorMessage(e)) });
  };
  return (
    <Modal
      open={!!pattern}
      onClose={onClose}
      size="lg"
      title={editing ? 'Edit rotation pattern' : 'New rotation pattern'}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={submit} loading={save.isPending}>
            Save pattern
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        {err && <Alert tone="red">{err}</Alert>}
        <Field label="Name" required>
          <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. ICU 8-day rotation" />
        </Field>
        <Field label="Description">
          <Textarea rows={2} value={desc} onChange={(e) => setDesc(e.target.value)} />
        </Field>
        <div>
          <p className="mb-1.5 text-xs font-medium text-ink-soft">Sequence ({seq.length} days) — click a step to remove it</p>
          <div className="flex min-h-[40px] flex-wrap gap-1 rounded-lg border border-dashed border-slate-300 p-2">
            {seq.map((c, i) => (
              <button key={i} type="button" onClick={() => setSeq(seq.filter((_, idx) => idx !== i))} className="group inline-flex items-center gap-0.5" aria-label={`Remove step ${i + 1} (${c})`}>
                {c === 'OFF' ? <Badge>OFF</Badge> : <ShiftChip shift={shiftBy(c)} code={c} compact />}
                <X className="h-3 w-3 text-ink-muted opacity-0 group-hover:opacity-100" aria-hidden />
              </button>
            ))}
            {!seq.length && <span className="text-xs text-ink-muted">Add steps below.</span>}
          </div>
          <div className="mt-2 flex flex-wrap gap-1">
            {shifts.data?.map((s) => (
              <Button key={s.id} size="sm" variant="outline" onClick={() => setSeq([...seq, s.code])}>
                + {s.code}
              </Button>
            ))}
            <Button size="sm" variant="outline" onClick={() => setSeq([...seq, 'OFF'])}>
              + OFF
            </Button>
          </div>
        </div>
        <div>
          <p className="mb-1.5 text-xs font-medium text-ink-soft">Departments (none = all)</p>
          <div className="grid gap-1.5 sm:grid-cols-2">
            {(deps.data ?? [])
              .filter((d) => d.clinical)
              .map((d) => (
                <Checkbox key={d.id} checked={scope.includes(d.id)} onChange={(e) => setScope(e.target.checked ? [...scope, d.id] : scope.filter((x) => x !== d.id))} label={d.name} />
              ))}
          </div>
        </div>
      </div>
    </Modal>
  );
}
