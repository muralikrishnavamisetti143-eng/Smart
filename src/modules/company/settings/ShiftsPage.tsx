import { useMemo, useState } from 'react';
import { Alert, Badge, Button, DataTable, EmptyState, Field, FormGrid, Input, Modal, Select, Textarea, type Column } from '@/components/ui';
import { usePermissions } from '@/auth/store';
import { apiErrorMessage } from '@/lib/http';
import { formatDate } from '@/lib/utils';
import { SettingsToolbar, Switch, today } from './parts';
import { blocksMinutes, hrs, latestPerCode, SHIFT_TYPE_LABEL, SHIFT_TYPES, useCreateShift, useShiftDocs, useUpdateShift, type ShiftDoc, type ShiftInput } from './shiftsApi';

const INFO = (
  <>
    A shift sets the in and out time, the break, and how many minutes late or early are still allowed. Overtime counts only after the &quot;overtime after&quot; minutes past the
    shift end. A <b>flexible</b> shift is a window: people can start any time in the window, are late only after the latest start time, and must work the minimum hours. Changing the
    timing of a shift already used in rosters needs a later &quot;effective from&quot; date; the old timing stays for past days.
  </>
);

function timesOf(s: ShiftDoc) {
  const first = s.blocks[0];
  const last = s.blocks[s.blocks.length - 1];
  return { in: first?.start ?? '—', out: last?.end ?? '—' };
}

/** Company Settings → Shifts: every shift the company works (general, night, split, flexible ...). */
export default function ShiftsPage() {
  const { can } = usePermissions();
  const manage = can('shift.manage');
  const shifts = useShiftDocs();
  const update = useUpdateShift();
  const [q, setQ] = useState('');
  const [info, setInfo] = useState(false);
  const [editing, setEditing] = useState<ShiftDoc | 'new' | null>(null);
  const [toggleErr, setToggleErr] = useState<string | null>(null);

  const rows = useMemo(() => {
    const all = latestPerCode(shifts.data ?? []);
    const s = q.trim().toLowerCase();
    return s ? all.filter((r) => r.name.toLowerCase().includes(s) || r.code.toLowerCase().includes(s)) : all;
  }, [shifts.data, q]);

  const cols: Column<ShiftDoc>[] = [
    { key: 'code', header: 'Code', cell: (s) => <span className="font-mono text-xs">{s.code}</span> },
    {
      key: 'name',
      header: 'Shift name',
      cell: (s) => (
        <button type="button" className="font-medium text-brand-700 hover:underline" onClick={() => setEditing(s)}>
          {s.name}
        </button>
      ),
    },
    { key: 'type', header: 'Type', cell: (s) => (s.type === 'flexible' ? <Badge tone="purple">Flexible</Badge> : SHIFT_TYPE_LABEL[s.type] ?? s.type) },
    {
      key: 'in',
      header: 'In time',
      cell: (s) => (s.type === 'flexible' ? <span className="whitespace-nowrap">{timesOf(s).in}–{timesOf(s).out} window</span> : timesOf(s).in),
    },
    {
      key: 'out',
      header: 'Out time',
      cell: (s) => (s.type === 'flexible' ? <span className="whitespace-nowrap text-ink-muted">Min {hrs(s.min_work_minutes)} work</span> : timesOf(s).out),
    },
    { key: 'desc', header: 'Description', cell: (s) => <span className="line-clamp-2 max-w-[240px] text-xs">{s.description || '—'}</span> },
    { key: 'n', header: 'Employee count', align: 'center', cell: (s) => s.employee_count ?? 0 },
    { key: 'status', header: 'Status', cell: (s) => (s.active ? 'Active' : <span className="text-ink-muted">Inactive</span>) },
    {
      key: 'a',
      header: 'Action',
      cell: (s) => (
        <Switch
          on={s.active}
          label={`${s.active ? 'Switch off' : 'Switch on'} ${s.name}`}
          disabled={!manage || update.isPending}
          onChange={() => {
            setToggleErr(null);
            update.mutate({ id: s.id, data: { active: !s.active } }, { onError: (e) => setToggleErr(apiErrorMessage(e)) });
          }}
        />
      ),
    },
  ];

  return (
    <div>
      <SettingsToolbar
        title="Shifts"
        subtitle="The working hours people are rostered on or given as their own shift."
        onAdd={manage ? () => setEditing('new') : undefined}
        info={INFO}
        infoOpen={info}
        onInfo={() => setInfo(!info)}
        search={q}
        onSearch={setQ}
        searchPlaceholder="Search by name or code"
      />
      {toggleErr && (
        <Alert tone="red" className="mb-3">
          {toggleErr}
        </Alert>
      )}
      <DataTable
        columns={cols}
        rows={rows}
        rowKey={(s) => s.id}
        loading={shifts.isLoading}
        error={shifts.error ? apiErrorMessage(shifts.error) : null}
        onRetry={shifts.refetch}
        empty={<EmptyState title="No shifts yet" description="Add the shifts your company works." action={manage ? <Button onClick={() => setEditing('new')}>Add shift</Button> : undefined} />}
      />
      <p className="mt-2 text-right text-xs text-ink-muted">Total records: {rows.length}</p>
      {editing && <ShiftModal shift={editing === 'new' ? null : editing} manage={manage} onClose={() => setEditing(null)} />}
    </div>
  );
}

interface FormState {
  code: string;
  name: string;
  type: string;
  start: string;
  end: string;
  start2: string;
  end2: string;
  break_minutes: string;
  grace_minutes: string;
  early_out_grace_minutes: string;
  ot_threshold_minutes: string;
  description: string;
  effective_from: string;
  flex_latest_start: string;
  min_hours: string;
}

function initial(s: ShiftDoc | null): FormState {
  return {
    code: s?.code ?? '',
    name: s?.name ?? '',
    type: s?.type ?? 'general',
    start: s?.blocks[0]?.start ?? '09:00',
    end: s?.blocks[0]?.end ?? '18:00',
    start2: s?.blocks[1]?.start ?? '17:00',
    end2: s?.blocks[1]?.end ?? '21:00',
    break_minutes: String(s?.break_minutes ?? 60),
    grace_minutes: String(s?.grace_minutes ?? 10),
    early_out_grace_minutes: String(s?.early_out_grace_minutes ?? 10),
    ot_threshold_minutes: String(s?.ot_threshold_minutes ?? 30),
    description: s?.description ?? '',
    effective_from: s?.effective_from ?? today(),
    flex_latest_start: s?.flex_latest_start ?? '',
    min_hours: s?.min_work_minutes ? String(Math.round((s.min_work_minutes / 60) * 100) / 100) : '',
  };
}

function toInput(f: FormState): ShiftInput {
  const flexible = f.type === 'flexible';
  const blocks = [{ start: f.start, end: f.end }];
  if (f.type === 'split') blocks.push({ start: f.start2, end: f.end2 });
  return {
    code: f.code.trim().toUpperCase(),
    name: f.name.trim(),
    type: f.type,
    blocks,
    break_minutes: Number(f.break_minutes) || 0,
    grace_minutes: Number(f.grace_minutes) || 0,
    early_out_grace_minutes: Number(f.early_out_grace_minutes) || 0,
    ot_threshold_minutes: Number(f.ot_threshold_minutes) || 0,
    description: f.description.trim() || null,
    effective_from: f.effective_from,
    flex_latest_start: flexible ? f.flex_latest_start || null : null,
    min_work_minutes: flexible ? Math.round((Number(f.min_hours) || 0) * 60) || null : null,
  };
}

function ShiftModal({ shift, manage, onClose }: { shift: ShiftDoc | null; manage: boolean; onClose: () => void }) {
  const create = useCreateShift();
  const update = useUpdateShift();
  const [f, setF] = useState<FormState>(() => initial(shift));
  const [err, setErr] = useState<string | null>(null);
  const set = <K extends keyof FormState>(k: K, v: FormState[K]) => setF((p) => ({ ...p, [k]: v }));
  const flexible = f.type === 'flexible';
  const body = toInput(f);
  const span = blocksMinutes(body.blocks);
  const working = Math.max(0, span - body.break_minutes);

  const validate = (): string | null => {
    if (!/^[A-Z0-9_]{1,12}$/.test(body.code)) return 'Code: 1–12 capital letters, digits or _';
    if (!body.name) return 'Enter the shift name';
    if (!f.start || !f.end) return 'Enter the start and end time';
    if (!body.effective_from) return 'Enter the effective from date';
    if (flexible) {
      if (!body.min_work_minutes) return 'Enter the minimum hours to work';
      if (body.min_work_minutes > working) return 'Minimum hours are longer than the window (less break)';
    }
    return null;
  };

  const submit = () => {
    setErr(null);
    const v = validate();
    if (v) return setErr(v);
    const onError = (e: unknown) => setErr(apiErrorMessage(e));
    if (!shift) return create.mutate(body, { onSuccess: onClose, onError });
    // only the changed fields
    const before = toInput(initial(shift));
    const changes: Partial<ShiftInput> = {};
    (Object.keys(body) as (keyof ShiftInput)[]).forEach((k) => {
      if (k === 'code') return;
      if (JSON.stringify(body[k]) !== JSON.stringify(before[k])) (changes as Record<string, unknown>)[k] = body[k];
    });
    if (flexible && (changes.type || changes.flex_latest_start !== undefined || changes.min_work_minutes !== undefined || changes.blocks)) {
      changes.min_work_minutes = body.min_work_minutes;
      changes.flex_latest_start = body.flex_latest_start;
    }
    if (!Object.keys(changes).length) return onClose();
    update.mutate({ id: shift.id, data: changes }, { onSuccess: onClose, onError });
  };

  const num = (k: keyof FormState, label: string, hint?: string) => (
    <Field label={label} hint={hint}>
      <Input type="number" min={0} inputMode="numeric" value={f[k]} onChange={(e) => set(k, e.target.value)} disabled={!manage} />
    </Field>
  );

  return (
    <Modal
      open
      onClose={onClose}
      size="lg"
      title={shift ? `Edit ${shift.name}` : 'Add shift'}
      description={shift ? `Version ${shift.version ?? 1} · effective from ${formatDate(shift.effective_from)}` : undefined}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            {manage ? 'Cancel' : 'Close'}
          </Button>
          {manage && (
            <Button loading={create.isPending || update.isPending} onClick={submit}>
              Save
            </Button>
          )}
        </>
      }
    >
      <div className="space-y-4">
        {err && <Alert tone="red">{err}</Alert>}
        <FormGrid>
          <Field label="Code" required hint="Capital letters, digits or _ (max 12)">
            <Input value={f.code} maxLength={12} onChange={(e) => set('code', e.target.value.toUpperCase().replace(/[^A-Z0-9_]/g, ''))} disabled={!!shift || !manage} placeholder="DAY" />
          </Field>
          <Field label="Shift name" required>
            <Input value={f.name} maxLength={60} onChange={(e) => set('name', e.target.value)} disabled={!manage} placeholder="Day shift" autoFocus={!shift} />
          </Field>
          <Field label="Type" required>
            <Select value={f.type} onChange={(e) => set('type', e.target.value)} options={SHIFT_TYPES.map((t) => ({ value: t, label: SHIFT_TYPE_LABEL[t] }))} disabled={!manage} />
          </Field>
          <Field label="Effective from" required hint={shift ? 'A later date creates a new version; past days keep the old timing' : undefined}>
            <Input type="date" value={f.effective_from} onChange={(e) => set('effective_from', e.target.value)} disabled={!manage} />
          </Field>
          <Field label={flexible ? 'Window starts' : f.type === 'split' ? 'First part: start' : 'Start time'} required>
            <Input type="time" value={f.start} onChange={(e) => set('start', e.target.value)} disabled={!manage} />
          </Field>
          <Field label={flexible ? 'Window ends' : f.type === 'split' ? 'First part: end' : 'End time'} required>
            <Input type="time" value={f.end} onChange={(e) => set('end', e.target.value)} disabled={!manage} />
          </Field>
          {f.type === 'split' && (
            <>
              <Field label="Second part: start" required>
                <Input type="time" value={f.start2} onChange={(e) => set('start2', e.target.value)} disabled={!manage} />
              </Field>
              <Field label="Second part: end" required>
                <Input type="time" value={f.end2} onChange={(e) => set('end2', e.target.value)} disabled={!manage} />
              </Field>
            </>
          )}
        </FormGrid>

        {flexible && (
          <div className="rounded-lg border border-violet-200 bg-violet-50/50 p-3">
            <p className="mb-3 text-sm text-violet-900">People can start any time in the window, are late only after the latest start time, and must work the minimum hours.</p>
            <FormGrid>
              <Field label="Latest start time" hint="Leave empty for no late marking">
                <Input type="time" value={f.flex_latest_start} onChange={(e) => set('flex_latest_start', e.target.value)} disabled={!manage} />
              </Field>
              <Field label="Minimum hours to work" required hint="For example 8 or 7.5">
                <Input type="number" min={0.5} step={0.5} max={24} value={f.min_hours} onChange={(e) => set('min_hours', e.target.value)} disabled={!manage} />
              </Field>
            </FormGrid>
          </div>
        )}

        <FormGrid cols={4}>
          {num('break_minutes', 'Break (minutes)', 'Unpaid, taken off')}
          {num('grace_minutes', 'Late grace (minutes)')}
          {num('early_out_grace_minutes', 'Early-out grace (minutes)')}
          {num('ot_threshold_minutes', 'Overtime after (minutes)', 'Past the shift end')}
        </FormGrid>
        <p className="text-xs text-ink-muted">
          Total shift: <b>{hrs(span)}</b> · Working hours after break: <b>{hrs(working)}</b>
        </p>
        <Field label="Description">
          <Textarea rows={2} maxLength={300} value={f.description} onChange={(e) => set('description', e.target.value)} disabled={!manage} />
        </Field>
      </div>
    </Modal>
  );
}
