import { useState } from 'react';
import { useFieldArray, useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { Lock, Pencil, Plus, Rocket, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import {
  Alert,
  Badge,
  Button,
  Card,
  Checkbox,
  ConfirmDialog,
  EmptyState,
  Field,
  FormGrid,
  Input,
  Modal,
  PageHeader,
  Select,
} from '@/components/ui';
import { Can } from '@/auth/guards';
import { usePermissions } from '@/auth/store';
import { apiErrorCode, apiErrorMessage } from '@/lib/http';
import { formatDate, titleCase } from '@/lib/utils';
import { useCycles, useLaunchCycle, useLockCycle, useSaveCycle } from '../api';
import { CycleStatusBadge, QueryBlock, WeightTotal } from '../components/shared';
import type { Cycle } from '../types';
import { APPRAISAL_STAGES, STAGE_LABELS } from '../types';

const schema = z
  .object({
    name: z.string().trim().min(3, 'Name is required'),
    type: z.enum(['annual', 'half_yearly', 'probation']),
    period_start: z.string().min(1, 'Required'),
    period_end: z.string().min(1, 'Required'),
    scale_max: z.coerce.number().int().min(3).max(10),
    labels: z.string().min(1, 'Required'),
    anonymous_360: z.boolean(),
    criteria: z
      .array(
        z.object({
          id: z.string().optional(),
          name: z.string().trim().min(2, 'Name required'),
          weight: z.coerce.number().min(1, '≥ 1').max(100),
          kind: z.enum(['competency', 'goals']),
        }),
      )
      .min(1, 'Add at least one criterion'),
    self_due: z.string().min(1, 'Required'),
    manager_due: z.string().min(1, 'Required'),
    feedback_due: z.string().min(1, 'Required'),
    calibration_due: z.string().min(1, 'Required'),
    signoff_due: z.string().min(1, 'Required'),
  })
  .refine((v) => v.period_end > v.period_start, { path: ['period_end'], message: 'Must be after period start' })
  .refine((v) => v.labels.split(',').map((s) => s.trim()).filter(Boolean).length === v.scale_max, { path: ['labels'], message: 'Provide one label per rating point, comma-separated' })
  .refine((v) => v.criteria.reduce((s, c) => s + Number(c.weight || 0), 0) === 100, { path: ['criteria'], message: 'Criteria weights must total 100% (WEIGHTS_NOT_100)' });

type FormValues = z.infer<typeof schema>;

const DEFAULT_LABELS = 'Unsatisfactory, Needs improvement, Meets expectations, Exceeds expectations, Outstanding';

function toForm(c?: Cycle): FormValues {
  return c
    ? {
        name: c.name,
        type: c.type,
        period_start: c.period_start,
        period_end: c.period_end,
        scale_max: c.rating_scale.max,
        labels: c.rating_scale.labels.join(', '),
        anonymous_360: c.anonymous_360,
        criteria: c.criteria.map((x) => ({ id: x.id, name: x.name, weight: x.weight, kind: x.kind })),
        ...c.stage_dates,
      }
    : {
        name: '',
        type: 'annual',
        period_start: '',
        period_end: '',
        scale_max: 5,
        labels: DEFAULT_LABELS,
        anonymous_360: true,
        criteria: [
          { name: 'Clinical / technical competence', weight: 30, kind: 'competency' },
          { name: 'Patient care & safety', weight: 25, kind: 'competency' },
          { name: 'Goal / KPI achievement', weight: 25, kind: 'goals' },
          { name: 'Teamwork & communication', weight: 10, kind: 'competency' },
          { name: 'Attendance & punctuality', weight: 10, kind: 'competency' },
        ],
        self_due: '',
        manager_due: '',
        feedback_due: '',
        calibration_due: '',
        signoff_due: '',
      };
}

function CycleForm({ cycle, onClose }: { cycle?: Cycle; onClose: () => void }) {
  const [serverError, setServerError] = useState<string | null>(null);
  const form = useForm<FormValues>({ resolver: zodResolver(schema), defaultValues: toForm(cycle) });
  const { register, control, handleSubmit, watch, formState, setError } = form;
  const crit = useFieldArray({ control, name: 'criteria' });
  const total = (watch('criteria') ?? []).reduce((s, c) => s + Number(c.weight || 0), 0);
  const save = useSaveCycle(() => onClose());
  const e = formState.errors;

  const submit = handleSubmit((v) => {
    setServerError(null);
    save.mutate(
      {
        id: cycle?.id,
        data: {
          name: v.name,
          type: v.type,
          period_start: v.period_start,
          period_end: v.period_end,
          rating_scale: { min: 1, max: v.scale_max, labels: v.labels.split(',').map((s) => s.trim()).filter(Boolean) },
          criteria: v.criteria.map((c, i) => ({ id: c.id || `c_${i + 1}_${c.name.toLowerCase().replace(/[^a-z]+/g, '').slice(0, 6)}`, name: c.name, weight: Number(c.weight), kind: c.kind })),
          stage_dates: { self_due: v.self_due, manager_due: v.manager_due, feedback_due: v.feedback_due, calibration_due: v.calibration_due, signoff_due: v.signoff_due },
          anonymous_360: v.anonymous_360,
        },
      },
      {
        onError: (err) => {
          const code = apiErrorCode(err);
          if (code === 'WEIGHTS_NOT_100') setError('criteria', { message: apiErrorMessage(err) });
          setServerError(apiErrorMessage(err));
        },
      },
    );
  });

  return (
    <Modal
      open
      onClose={onClose}
      size="xl"
      title={cycle ? `Edit ${cycle.name}` : 'New appraisal cycle'}
      description="Rating scale, weighted criteria and stage dates. Locked cycles are immutable."
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={submit} loading={save.isPending} disabled={total !== 100}>
            Save cycle
          </Button>
        </>
      }
    >
      <form onSubmit={submit} className="space-y-6">
        {serverError && <Alert tone="red">{serverError}</Alert>}
        <FormGrid cols={2}>
          <Field label="Cycle name" required error={e.name?.message}>
            <Input {...register('name')} invalid={!!e.name} placeholder="Annual Appraisal FY 2027-28" />
          </Field>
          <Field label="Type" required>
            <Select
              {...register('type')}
              options={[
                { value: 'annual', label: 'Annual' },
                { value: 'half_yearly', label: 'Half-yearly' },
                { value: 'probation', label: 'Probation-end' },
              ]}
            />
          </Field>
          <Field label="Period start" required error={e.period_start?.message}>
            <Input type="date" {...register('period_start')} invalid={!!e.period_start} />
          </Field>
          <Field label="Period end" required error={e.period_end?.message}>
            <Input type="date" {...register('period_end')} invalid={!!e.period_end} />
          </Field>
          <Field label="Rating scale" hint="1 to N">
            <Select {...register('scale_max')} options={[3, 4, 5, 7, 10].map((n) => ({ value: String(n), label: `1 – ${n}` }))} />
          </Field>
          <Field label="Scale labels" required error={e.labels?.message} hint="Comma-separated, lowest first">
            <Input {...register('labels')} invalid={!!e.labels} />
          </Field>
        </FormGrid>
        <Checkbox {...register('anonymous_360')} label="360 feedback is anonymous (employees and managers see consolidated themes only)" />

        <div>
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <h4 className="text-sm font-semibold text-ink">Weighted criteria</h4>
            <WeightTotal total={total} />
          </div>
          {e.criteria?.message && <p className="mb-2 text-xs text-red-600">{e.criteria.message}</p>}
          <div className="space-y-2">
            {crit.fields.map((f, i) => (
              <div key={f.id} className="grid grid-cols-12 items-start gap-2">
                <div className="col-span-12 sm:col-span-6">
                  <Input aria-label={`Criterion ${i + 1} name`} {...register(`criteria.${i}.name`)} invalid={!!e.criteria?.[i]?.name} />
                </div>
                <div className="col-span-5 sm:col-span-3">
                  <Select
                    aria-label="Kind"
                    {...register(`criteria.${i}.kind`)}
                    options={[
                      { value: 'competency', label: 'Competency' },
                      { value: 'goals', label: 'Goals roll-up' },
                    ]}
                  />
                </div>
                <div className="col-span-5 sm:col-span-2">
                  <Input type="number" aria-label="Weight %" {...register(`criteria.${i}.weight`)} invalid={!!e.criteria?.[i]?.weight} />
                </div>
                <div className="col-span-2 sm:col-span-1">
                  <Button variant="ghost" size="icon" aria-label="Remove criterion" onClick={() => crit.remove(i)} disabled={crit.fields.length <= 1}>
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </div>
              </div>
            ))}
          </div>
          <Button variant="outline" size="sm" className="mt-2" icon={<Plus className="h-3.5 w-3.5" />} onClick={() => crit.append({ name: '', weight: 0, kind: 'competency' })}>
            Add criterion
          </Button>
        </div>

        <div>
          <h4 className="mb-2 text-sm font-semibold text-ink">Stage dates</h4>
          <FormGrid cols={3}>
            {(['self_due', 'manager_due', 'feedback_due', 'calibration_due', 'signoff_due'] as const).map((k) => (
              <Field key={k} label={`${titleCase(k.replace('_due', ''))} due`} required error={e[k]?.message}>
                <Input type="date" {...register(k)} invalid={!!e[k]} />
              </Field>
            ))}
          </FormGrid>
        </div>
      </form>
    </Modal>
  );
}

export default function CyclesPage() {
  const q = useCycles();
  const { can } = usePermissions();
  const [edit, setEdit] = useState<Cycle | 'new' | null>(null);
  const [launch, setLaunch] = useState<Cycle | null>(null);
  const [lock, setLock] = useState<Cycle | null>(null);
  const launchM = useLaunchCycle();
  const lockM = useLockCycle();

  return (
    <div>
      <PageHeader
        title="Appraisal cycles"
        subtitle="Annual, half-yearly and probation-end cycles with rating scales and weighted criteria"
        actions={
          <Can permission="performance.manage">
            <Button icon={<Plus className="h-4 w-4" />} onClick={() => setEdit('new')}>
              New cycle
            </Button>
          </Can>
        }
      />
      <QueryBlock isLoading={q.isLoading} error={q.error} onRetry={() => q.refetch()}>
        {q.data?.length === 0 ? (
          <Card>
            <EmptyState title="No cycles yet" description="Create the first appraisal cycle." action={can('performance.manage') ? <Button onClick={() => setEdit('new')}>New cycle</Button> : undefined} />
          </Card>
        ) : (
          <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
            {q.data?.map((c) => {
              const locked = c.status === 'locked';
              return (
                <Card key={c.id}>
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <h3 className="text-sm font-semibold text-ink">{c.name}</h3>
                      <p className="mt-0.5 text-xs text-ink-muted">
                        {titleCase(c.type)} · {formatDate(c.period_start)} – {formatDate(c.period_end)} · Scale 1–{c.rating_scale.max} · v{c.version}
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      {c.anonymous_360 && <Badge tone="purple">Anonymous 360</Badge>}
                      <CycleStatusBadge status={c.status} />
                    </div>
                  </div>
                  <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
                    <div>
                      <p className="mb-1 text-xs font-medium text-ink-muted">Criteria</p>
                      <ul className="space-y-1 text-sm">
                        {c.criteria.map((cr) => (
                          <li key={cr.id} className="flex justify-between gap-2">
                            <span className="truncate">{cr.name}</span>
                            <span className="font-medium text-ink">{cr.weight}%</span>
                          </li>
                        ))}
                      </ul>
                    </div>
                    <div>
                      <p className="mb-1 text-xs font-medium text-ink-muted">Stage dates</p>
                      <ul className="space-y-1 text-sm">
                        {(['self_due', 'manager_due', 'feedback_due', 'calibration_due', 'signoff_due'] as const).map((k) => (
                          <li key={k} className="flex justify-between gap-2">
                            <span>{titleCase(k.replace('_due', ''))}</span>
                            <span className="text-ink-soft">{formatDate(c.stage_dates[k])}</span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  </div>
                  {c.stats && c.stats.total > 0 && (
                    <div className="mt-4 flex flex-wrap gap-1.5">
                      {APPRAISAL_STAGES.filter((s) => c.stats?.by_stage[s]).map((s) => (
                        <Badge key={s} tone="gray">
                          {STAGE_LABELS[s]}: {c.stats?.by_stage[s]}
                        </Badge>
                      ))}
                    </div>
                  )}
                  {locked && (
                    <p className="mt-3 inline-flex items-center gap-1 text-xs text-violet-700">
                      <Lock className="h-3 w-3" /> Locked {formatDate(c.locked_at)} — immutable; corrections are tracked adjustments.
                    </p>
                  )}
                  <Can permission="performance.manage">
                    <div className="mt-4 flex flex-wrap gap-2 border-t border-slate-100 pt-3">
                      <Button size="sm" variant="outline" icon={<Pencil className="h-3.5 w-3.5" />} disabled={locked} title={locked ? 'CYCLE_LOCKED' : undefined} onClick={() => setEdit(c)}>
                        Edit
                      </Button>
                      {c.status === 'draft' && (
                        <Button size="sm" icon={<Rocket className="h-3.5 w-3.5" />} onClick={() => setLaunch(c)}>
                          Launch
                        </Button>
                      )}
                      {c.status === 'open' && (
                        <Button size="sm" variant="outline" icon={<Lock className="h-3.5 w-3.5" />} onClick={() => setLock(c)}>
                          Close & lock
                        </Button>
                      )}
                    </div>
                  </Can>
                </Card>
              );
            })}
          </div>
        )}
      </QueryBlock>

      {edit && <CycleForm cycle={edit === 'new' ? undefined : edit} onClose={() => setEdit(null)} />}
      <ConfirmDialog
        open={!!launch}
        onClose={() => setLaunch(null)}
        title={`Launch ${launch?.name}?`}
        message="Appraisals are created for all active staff and everyone is notified that self-assessment is due."
        confirmLabel="Launch cycle"
        loading={launchM.isPending}
        onConfirm={() => launch && launchM.mutate(launch.id, { onSuccess: () => setLaunch(null) })}
      />
      <ConfirmDialog
        open={!!lock}
        onClose={() => setLock(null)}
        title={`Close and lock ${lock?.name}?`}
        message="Locking finalises all appraisals and makes history immutable. Later changes must be tracked adjustments."
        confirmLabel="Lock cycle"
        tone="danger"
        loading={lockM.isPending}
        onConfirm={() =>
          lock &&
          lockM.mutate(
            { id: lock.id },
            {
              onSuccess: () => setLock(null),
              onError: (err) => {
                if (apiErrorCode(err) === 'APPRAISALS_INCOMPLETE') toast.info('Finalise or sign off the remaining appraisals first.');
              },
            },
          )
        }
      />
    </div>
  );
}
