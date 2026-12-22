import { useEffect, useMemo, useState } from 'react';
import { Alert, Badge, Button, Checkbox, DataTable, EmptyState, Field, Input, Modal, Select, type Column } from '@/components/ui';
import { usePermissions } from '@/auth/store';
import { apiErrorMessage } from '@/lib/http';
import { formatDate } from '@/lib/utils';
import { SettingsToolbar, today } from './parts';
import { useActiveShifts, useAssignShifts, useRotations, useShiftAssignments, type AssignMode, type ShiftAssignment } from './shiftsApi';

const INFO =
  "Attendance uses the roster first; if there is no roster entry for a day it uses the employee's own shift or rotation here, else the company default shift from Attendance Timings.";

type Filter = 'all' | AssignMode;

/** Company Settings → Employee shifts: give people their own fixed shift or rotation. */
export default function EmployeeShiftsPage() {
  const { can } = usePermissions();
  const manage = can('shift.manage');
  const [q, setQ] = useState('');
  const [dq, setDq] = useState('');
  useEffect(() => {
    const t = setTimeout(() => setDq(q.trim()), 300);
    return () => clearTimeout(t);
  }, [q]);
  const [filter, setFilter] = useState<Filter>('all');
  const [info, setInfo] = useState(false);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [action, setAction] = useState<AssignMode | null>(null);
  const list = useShiftAssignments({ q: dq });
  const shifts = useActiveShifts();
  const shiftName = (c: string | null) => (c ? `${shifts.data?.find((s) => s.code === c)?.name ?? c} (${c})` : '—');

  const rows = useMemo(() => (list.data ?? []).filter((r) => filter === 'all' || r.mode === filter), [list.data, filter]);
  const allPicked = rows.length > 0 && rows.every((r) => picked.has(r.employee_id));
  const toggle = (id: string) => {
    const n = new Set(picked);
    if (n.has(id)) n.delete(id);
    else n.add(id);
    setPicked(n);
  };
  const toggleAll = () => {
    const n = new Set(picked);
    rows.forEach((r) => (allPicked ? n.delete(r.employee_id) : n.add(r.employee_id)));
    setPicked(n);
  };

  const current = (r: ShiftAssignment) => {
    if (r.mode === 'fixed') return <span>{shiftName(r.shift_code)}</span>;
    if (r.mode === 'rotational')
      return (
        <span>
          Rotation: {r.rotation_name ?? '—'}
          {r.rotation_start && <span className="text-ink-muted"> from {formatDate(r.rotation_start)}</span>}
        </span>
      );
    return <span className="text-ink-muted">Company default</span>;
  };

  const cols: Column<ShiftAssignment>[] = [
    ...(manage
      ? [
          {
            key: 'sel',
            header: <Checkbox checked={allPicked} onChange={toggleAll} aria-label="Select all shown" />,
            cell: (r: ShiftAssignment) => (
              <span onClick={(e) => e.stopPropagation()}>
                <Checkbox checked={picked.has(r.employee_id)} onChange={() => toggle(r.employee_id)} aria-label={`Select ${r.name}`} />
              </span>
            ),
            className: 'w-10',
          },
        ]
      : []),
    { key: 'name', header: 'Employee', cell: (r) => <span className="font-medium text-ink">{r.name}</span> },
    { key: 'code', header: 'Code', cell: (r) => r.employee_code ?? '—' },
    { key: 'shift', header: 'Current shift', cell: current },
    {
      key: 'mode',
      header: 'Type',
      cell: (r) => (r.mode === 'fixed' ? <Badge tone="blue">Fixed</Badge> : r.mode === 'rotational' ? <Badge tone="purple">Rotational</Badge> : <Badge>Default</Badge>),
    },
  ];

  return (
    <div>
      <SettingsToolbar
        title="Employee shifts"
        subtitle="Give employees their own fixed shift or a rotation."
        info={INFO}
        infoOpen={info}
        onInfo={() => setInfo(!info)}
        search={q}
        onSearch={setQ}
        searchPlaceholder="Search by name or code"
        extra={
          <Select
            className="w-full sm:w-44"
            aria-label="Filter"
            value={filter}
            onChange={(e) => setFilter(e.target.value as Filter)}
            options={[
              { value: 'all', label: 'All' },
              { value: 'fixed', label: 'Fixed shift' },
              { value: 'rotational', label: 'Rotational' },
              { value: 'none', label: 'No shift' },
            ]}
          />
        }
      />
      {manage && picked.size > 0 && (
        <div className="sticky top-0 z-10 mb-3 flex flex-wrap items-center gap-2 rounded-lg border border-brand-200 bg-brand-50 px-3 py-2">
          <span className="text-sm font-medium text-ink">{picked.size} selected</span>
          <div className="flex flex-wrap gap-2 sm:ml-auto">
            <Button size="sm" onClick={() => setAction('fixed')}>
              Assign fixed shift
            </Button>
            <Button size="sm" variant="outline" onClick={() => setAction('rotational')}>
              Assign rotation
            </Button>
            <Button size="sm" variant="outline" onClick={() => setAction('none')}>
              Remove
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setPicked(new Set())}>
              Clear
            </Button>
          </div>
        </div>
      )}
      <DataTable
        columns={cols}
        rows={rows}
        rowKey={(r) => r.employee_id}
        loading={list.isLoading}
        error={list.error ? apiErrorMessage(list.error) : null}
        onRetry={list.refetch}
        onRowClick={manage ? (r) => toggle(r.employee_id) : undefined}
        empty={<EmptyState title="Nobody found" description="Change the search or filter." />}
      />
      <p className="mt-2 text-right text-xs text-ink-muted">Total records: {rows.length}</p>
      {action && (
        <AssignModal
          mode={action}
          ids={[...picked]}
          onClose={() => setAction(null)}
          onDone={() => {
            setAction(null);
            setPicked(new Set());
          }}
        />
      )}
    </div>
  );
}

function AssignModal({ mode, ids, onClose, onDone }: { mode: AssignMode; ids: string[]; onClose: () => void; onDone: () => void }) {
  const shifts = useActiveShifts();
  const rotations = useRotations();
  const assign = useAssignShifts();
  const [shift, setShift] = useState('');
  const [rotation, setRotation] = useState('');
  const [start, setStart] = useState(today());
  const ok = mode === 'none' || (mode === 'fixed' ? !!shift : !!rotation && !!start);
  const title = mode === 'fixed' ? 'Assign fixed shift' : mode === 'rotational' ? 'Assign rotation' : 'Remove own shift';
  const submit = () =>
    assign.mutate(
      {
        employee_ids: ids,
        mode,
        shift_code: mode === 'fixed' ? shift : undefined,
        rotation_id: mode === 'rotational' ? rotation : undefined,
        rotation_start: mode === 'rotational' ? start : undefined,
      },
      { onSuccess: onDone },
    );
  return (
    <Modal
      open
      onClose={onClose}
      title={title}
      description={`${ids.length} employee(s)`}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button variant={mode === 'none' ? 'danger' : 'primary'} disabled={!ok} loading={assign.isPending} onClick={submit}>
            {mode === 'none' ? 'Remove' : 'Assign'}
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        {mode === 'fixed' && (
          <Field label="Shift" required hint="Flexible shifts can be given here too">
            <Select value={shift} onChange={(e) => setShift(e.target.value)} placeholder="Choose a shift" options={(shifts.data ?? []).map((s) => ({ value: s.code, label: `${s.name} (${s.code})` }))} />
          </Field>
        )}
        {mode === 'rotational' && (
          <>
            <Field label="Rotation" required>
              <Select value={rotation} onChange={(e) => setRotation(e.target.value)} placeholder="Choose a rotation" options={(rotations.data ?? []).map((r) => ({ value: r.id, label: r.name }))} />
            </Field>
            <Field label="Starts on" required hint="Step 1 of the rotation begins on this date">
              <Input type="date" value={start} onChange={(e) => setStart(e.target.value)} />
            </Field>
          </>
        )}
        {mode === 'none' && <p className="text-sm text-ink-soft">These employees will use the company default shift on days without a roster entry.</p>}
        {assign.error && <Alert tone="red">{apiErrorMessage(assign.error)}</Alert>}
      </div>
    </Modal>
  );
}
