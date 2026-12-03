import { useEffect, useState } from 'react';
import { useFieldArray, useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { Pencil, Plus, Power, Trash2 } from 'lucide-react';
import { Alert, Badge, Button, Checkbox, ConfirmDialog, DataTable, Drawer, EmptyState, Field, FormGrid, Input, Select, StatusBadge, type Column } from '@/components/ui';
import { toOptions, useFacilities } from '@/api/lookups';
import { apiErrorMessage } from '@/lib/http';
import { formatDate } from '@/lib/utils';
import { ruleErrorInfo, useSaveShift, useShifts } from '../api';
import { SHIFT_TYPES, type Shift, type ShiftInput } from '../types';
import { ShiftChip, shiftTime } from './ShiftBits';

const hhmm = /^([01]\d|2[0-3]):[0-5]\d$/;
const time = z.string().regex(hhmm, 'HH:mm');
const optTime = z.string().regex(hhmm, 'HH:mm').or(z.literal(''));

export const PAYROLL_COMPONENTS = [
  { value: 'NIGHT_ALW', label: 'Night shift allowance (NIGHT_ALW)' },
  { value: 'WKND_ALW', label: 'Weekend allowance (WKND_ALW)' },
  { value: 'SHIFT_ALW', label: 'Shift differential (SHIFT_ALW)' },
  { value: 'ONCALL_ALW', label: 'On-call / standby allowance (ONCALL_ALW)' },
];

const schema = z
  .object({
    code: z.string().regex(/^[A-Z0-9]{2,6}$/, '2–6 upper-case letters / digits'),
    name: z.string().trim().min(2, 'Name is required'),
    type: z.enum(['morning', 'evening', 'night', 'general', 'split', '12h', 'on_call', 'half_day']),
    start: time,
    end: time,
    second_start: optTime,
    second_end: optTime,
    crosses_midnight: z.boolean(),
    grace_minutes: z.number({ invalid_type_error: 'Required' }).min(0).max(120),
    breaks: z.array(z.object({ label: z.string().trim().min(1, 'Label'), minutes: z.number({ invalid_type_error: 'Minutes' }).min(1).max(180), paid: z.boolean() })),
    night_enabled: z.boolean(),
    night_start: optTime,
    night_end: optTime,
    ot_threshold_minutes: z.number({ invalid_type_error: 'Required' }).min(0).max(480),
    differential: z.boolean(),
    differentials: z.array(z.object({ kind: z.enum(['night', 'weekend', 'shift', 'on_call']), component_code: z.string().min(2, 'Map to a payroll component') })),
    facility_id: z.string(),
    effective_from: z.string().min(1, 'Required'),
  })
  .superRefine((v, ctx) => {
    if (v.end <= v.start && !v.crosses_midnight) ctx.addIssue({ code: 'custom', path: ['end'], message: 'End must be after start, or tick "crosses midnight"' });
    if (v.end > v.start && v.crosses_midnight) ctx.addIssue({ code: 'custom', path: ['crosses_midnight'], message: 'This shift ends the same day' });
    if (v.type === 'split') {
      if (!v.second_start || !v.second_end) ctx.addIssue({ code: 'custom', path: ['second_start'], message: 'Second block is required for split shifts' });
      else if (v.second_start < v.end) ctx.addIssue({ code: 'custom', path: ['second_start'], message: 'Blocks must not overlap' });
      else if (v.second_end <= v.second_start) ctx.addIssue({ code: 'custom', path: ['second_end'], message: 'End after start' });
    }
    if (v.night_enabled && (!v.night_start || !v.night_end)) ctx.addIssue({ code: 'custom', path: ['night_start'], message: 'Night window start and end' });
    if (v.differential && v.differentials.length === 0) ctx.addIssue({ code: 'custom', path: ['differential'], message: 'Add at least one differential' });
  });

type FormValues = z.infer<typeof schema>;

const toForm = (s?: Shift): FormValues => ({
  code: s?.code ?? '',
  name: s?.name ?? '',
  type: s?.type ?? 'morning',
  start: s?.start ?? '07:00',
  end: s?.end ?? '14:00',
  second_start: s?.second_start ?? '',
  second_end: s?.second_end ?? '',
  crosses_midnight: s?.crosses_midnight ?? false,
  grace_minutes: s?.grace_minutes ?? 10,
  breaks: s?.breaks ?? [{ label: 'Meal break', minutes: 30, paid: false }],
  night_enabled: !!s?.night_window,
  night_start: s?.night_window?.start ?? '22:00',
  night_end: s?.night_window?.end ?? '06:00',
  ot_threshold_minutes: s?.ot_threshold_minutes ?? 30,
  differential: s?.differential ?? false,
  differentials: s?.differentials ?? [],
  facility_id: s?.facility_id ?? '',
  effective_from: s?.effective_from ?? new Date().toISOString().slice(0, 10),
});

export function ShiftTemplatesTab() {
  const q = useShifts();
  const save = useSaveShift();
  const [editing, setEditing] = useState<Shift | 'new' | null>(null);
  const [toggle, setToggle] = useState<Shift | null>(null);

  const cols: Column<Shift>[] = [
    { key: 'code', header: 'Shift', cell: (s) => <ShiftChip shift={s} compact /> },
    {
      key: 'name',
      header: 'Name / type',
      cell: (s) => (
        <div>
          <p className="font-medium text-ink">{s.name}</p>
          <p className="text-xs text-ink-muted">{SHIFT_TYPES.find((t) => t.value === s.type)?.label}</p>
        </div>
      ),
    },
    { key: 'time', header: 'Time', cell: (s) => <span className="whitespace-nowrap">{shiftTime(s)}{s.crosses_midnight && <span className="ml-1 text-xs text-ink-muted">(+1)</span>}</span> },
    { key: 'hours', header: 'Net hrs', align: 'right', cell: (s) => s.hours },
    { key: 'grace', header: 'Grace', align: 'right', cell: (s) => `${s.grace_minutes} min` },
    { key: 'breaks', header: 'Breaks', cell: (s) => (s.breaks.length ? s.breaks.map((b) => `${b.minutes}m ${b.paid ? 'paid' : 'unpaid'}`).join(', ') : '—') },
    { key: 'night', header: 'Night window', cell: (s) => (s.night_window ? `${s.night_window.start}–${s.night_window.end}` : '—') },
    { key: 'ot', header: 'OT after', align: 'right', cell: (s) => `${s.ot_threshold_minutes} min` },
    {
      key: 'diff',
      header: 'Differentials',
      cell: (s) =>
        s.differential ? (
          <div className="flex flex-wrap gap-1">
            {s.differentials.map((d) => (
              <Badge key={d.kind} tone="teal">
                {d.kind.replace('_', '-')} → {d.component_code}
              </Badge>
            ))}
          </div>
        ) : (
          <span className="text-ink-muted">None</span>
        ),
    },
    { key: 'ver', header: 'Version', cell: (s) => <span className="whitespace-nowrap text-xs">v{s.version} · from {formatDate(s.effective_from)}</span> },
    { key: 'status', header: 'Status', cell: (s) => <StatusBadge status={s.status} /> },
    {
      key: 'act',
      header: '',
      align: 'right',
      cell: (s) => (
        <div className="flex justify-end gap-1">
          <Button size="icon" variant="ghost" aria-label={`Edit ${s.name}`} onClick={() => setEditing(s)}>
            <Pencil className="h-4 w-4" />
          </Button>
          <Button size="icon" variant="ghost" aria-label={s.status === 'active' ? `Deactivate ${s.name}` : `Activate ${s.name}`} onClick={() => setToggle(s)}>
            <Power className="h-4 w-4" />
          </Button>
        </div>
      ),
    },
  ];

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-ink-muted">Shift templates used by every roster. Editing creates a new effective-dated version; published rosters are not changed.</p>
        <Button icon={<Plus className="h-4 w-4" />} onClick={() => setEditing('new')}>
          New shift
        </Button>
      </div>
      <DataTable
        columns={cols}
        rows={q.data}
        rowKey={(s) => s.id}
        loading={q.isLoading}
        error={q.isError ? apiErrorMessage(q.error) : null}
        onRetry={() => q.refetch()}
        dense
        empty={<EmptyState title="No shift templates" action={<Button onClick={() => setEditing('new')}>New shift</Button>} />}
      />
      <ShiftDrawer shift={editing} onClose={() => setEditing(null)} />
      <ConfirmDialog
        open={!!toggle}
        onClose={() => setToggle(null)}
        loading={save.isPending}
        tone={toggle?.status === 'active' ? 'danger' : 'primary'}
        title={toggle?.status === 'active' ? `Deactivate ${toggle?.name}?` : `Activate ${toggle?.name}?`}
        message={toggle?.status === 'active' ? 'It will no longer be offered when building rosters. Existing assignments are not changed.' : 'The shift will be available in roster builders again.'}
        confirmLabel={toggle?.status === 'active' ? 'Deactivate' : 'Activate'}
        onConfirm={() => toggle && save.mutate({ id: toggle.id, data: { status: toggle.status === 'active' ? 'inactive' : 'active' } }, { onSuccess: () => setToggle(null) })}
      />
    </div>
  );
}

function ShiftDrawer({ shift, onClose }: { shift: Shift | 'new' | null; onClose: () => void }) {
  const editing = shift && shift !== 'new' ? shift : undefined;
  const facilities = useFacilities();
  const save = useSaveShift();
  const [err, setErr] = useState<string | null>(null);
  const { register, handleSubmit, reset, watch, control, setError, formState } = useForm<FormValues>({ resolver: zodResolver(schema), defaultValues: toForm(editing) });
  const breaks = useFieldArray({ control, name: 'breaks' });
  const diffs = useFieldArray({ control, name: 'differentials' });
  useEffect(() => {
    if (shift) {
      reset(toForm(editing));
      setErr(null);
    }
  }, [shift, editing, reset]);
  const e = formState.errors;
  const type = watch('type');
  const nightOn = watch('night_enabled');
  const diffOn = watch('differential');

  const onSubmit = (v: FormValues) => {
    setErr(null);
    const data: Partial<ShiftInput> = {
      code: v.code,
      name: v.name,
      type: v.type,
      start: v.start,
      end: v.end,
      second_start: v.type === 'split' ? v.second_start : null,
      second_end: v.type === 'split' ? v.second_end : null,
      crosses_midnight: v.crosses_midnight,
      grace_minutes: v.grace_minutes,
      breaks: v.breaks,
      night_window: v.night_enabled ? { start: v.night_start, end: v.night_end } : null,
      ot_threshold_minutes: v.ot_threshold_minutes,
      differential: v.differential,
      differentials: v.differential ? v.differentials : [],
      facility_id: v.facility_id || null,
      effective_from: v.effective_from,
    };
    save.mutate(
      { id: editing?.id, data },
      {
        onSuccess: onClose,
        onError: (er) => {
          const info = ruleErrorInfo(er);
          Object.entries(info.fieldErrors ?? {}).forEach(([k, msg]) => setError(k as keyof FormValues, { message: msg }));
          setErr(apiErrorMessage(er));
        },
      },
    );
  };

  return (
    <Drawer
      open={!!shift}
      onClose={onClose}
      width="lg"
      title={editing ? `Edit ${editing.name} (creates v${editing.version + 1})` : 'New shift template'}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={handleSubmit(onSubmit)} loading={save.isPending}>
            Save shift
          </Button>
        </>
      }
    >
      <form className="space-y-5" onSubmit={handleSubmit(onSubmit)}>
        {err && <Alert tone="red">{err}</Alert>}
        <FormGrid>
          <Field label="Code" required error={e.code?.message}>
            <Input {...register('code')} placeholder="e.g. NGT" invalid={!!e.code} />
          </Field>
          <Field label="Name" required error={e.name?.message}>
            <Input {...register('name')} invalid={!!e.name} />
          </Field>
          <Field label="Type" required>
            <Select {...register('type')} options={SHIFT_TYPES} />
          </Field>
          <Field label="Facility" hint="Leave empty for all facilities">
            <Select {...register('facility_id')} options={toOptions(facilities.data)} placeholder="All facilities" />
          </Field>
          <Field label="Start" required error={e.start?.message}>
            <Input type="time" {...register('start')} invalid={!!e.start} />
          </Field>
          <Field label="End" required error={e.end?.message}>
            <Input type="time" {...register('end')} invalid={!!e.end} />
          </Field>
          {type === 'split' && (
            <>
              <Field label="Second block start" required error={e.second_start?.message}>
                <Input type="time" {...register('second_start')} invalid={!!e.second_start} />
              </Field>
              <Field label="Second block end" required error={e.second_end?.message}>
                <Input type="time" {...register('second_end')} invalid={!!e.second_end} />
              </Field>
            </>
          )}
          <Field error={e.crosses_midnight?.message} className="sm:col-span-2">
            <Checkbox {...register('crosses_midnight')} label="Crosses midnight (counted once on its business date)" />
          </Field>
          <Field label="Grace period (minutes)" required error={e.grace_minutes?.message}>
            <Input type="number" min={0} {...register('grace_minutes', { valueAsNumber: true })} />
          </Field>
          <Field label="Overtime threshold (minutes after shift end)" required error={e.ot_threshold_minutes?.message}>
            <Input type="number" min={0} {...register('ot_threshold_minutes', { valueAsNumber: true })} />
          </Field>
          <Field label="Effective from" required error={e.effective_from?.message}>
            <Input type="date" {...register('effective_from')} />
          </Field>
        </FormGrid>

        <fieldset>
          <legend className="mb-2 flex w-full items-center justify-between text-sm font-semibold text-ink">
            Breaks
            <Button size="sm" variant="ghost" icon={<Plus className="h-3.5 w-3.5" />} onClick={() => breaks.append({ label: 'Break', minutes: 15, paid: true })}>
              Add break
            </Button>
          </legend>
          {e.breaks?.message && <p className="mb-1 text-xs text-red-600">{e.breaks.message}</p>}
          <div className="space-y-2">
            {breaks.fields.map((f, i) => (
              <div key={f.id} className="flex flex-wrap items-center gap-2">
                <Input className="w-40" aria-label="Break label" {...register(`breaks.${i}.label`)} />
                <Input className="w-24" type="number" aria-label="Minutes" {...register(`breaks.${i}.minutes`, { valueAsNumber: true })} />
                <Checkbox {...register(`breaks.${i}.paid`)} label="Paid" />
                <Button size="icon" variant="ghost" aria-label="Remove break" onClick={() => breaks.remove(i)}>
                  <Trash2 className="h-4 w-4" />
                </Button>
              </div>
            ))}
            {!breaks.fields.length && <p className="text-xs text-ink-muted">No breaks.</p>}
          </div>
        </fieldset>

        <fieldset className="space-y-2">
          <Checkbox {...register('night_enabled')} label="Night window (hours counted for night allowance)" />
          {nightOn && (
            <FormGrid>
              <Field label="Night window start" error={e.night_start?.message}>
                <Input type="time" {...register('night_start')} />
              </Field>
              <Field label="Night window end">
                <Input type="time" {...register('night_end')} />
              </Field>
            </FormGrid>
          )}
        </fieldset>

        <fieldset className="space-y-2">
          <Field error={e.differential?.message}>
            <Checkbox {...register('differential')} label="Carries shift differentials (flow to Payroll — no pay rate set here)" />
          </Field>
          {diffOn && (
            <div className="space-y-2">
              {diffs.fields.map((f, i) => (
                <div key={f.id} className="flex flex-wrap items-start gap-2">
                  <Select
                    className="w-36"
                    aria-label="Differential kind"
                    {...register(`differentials.${i}.kind`)}
                    options={[
                      { value: 'night', label: 'Night' },
                      { value: 'weekend', label: 'Weekend' },
                      { value: 'shift', label: 'Shift' },
                      { value: 'on_call', label: 'On-call' },
                    ]}
                  />
                  <div className="min-w-[220px] flex-1">
                    <Select aria-label="Payroll component" {...register(`differentials.${i}.component_code`)} options={PAYROLL_COMPONENTS} placeholder="Payroll component" invalid={!!e.differentials?.[i]?.component_code} />
                    {e.differentials?.[i]?.component_code && <p className="mt-1 text-xs text-red-600">{e.differentials[i]?.component_code?.message}</p>}
                  </div>
                  <Button size="icon" variant="ghost" aria-label="Remove differential" onClick={() => diffs.remove(i)}>
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </div>
              ))}
              <Button size="sm" variant="outline" icon={<Plus className="h-3.5 w-3.5" />} onClick={() => diffs.append({ kind: 'night', component_code: '' })}>
                Add differential
              </Button>
            </div>
          )}
        </fieldset>
      </form>
    </Drawer>
  );
}
