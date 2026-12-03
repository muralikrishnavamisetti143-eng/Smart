import { useState, type ReactNode } from 'react';
import { AlertTriangle, Link2, Lock, Pencil, Plus, Trash2, TrendingUp } from 'lucide-react';
import { Alert, Badge, Button, EmptyState, Field, Input, Modal, ProgressBar, Select, Textarea } from '@/components/ui';
import { apiErrorCode, apiErrorMessage } from '@/lib/http';
import { formatDate } from '@/lib/utils';
import { useGoalProgress, useSaveGoals } from '../api';
import type { Cycle, Goal, GoalDraft, GoalLevel } from '../types';
import { WeightTotal } from './shared';

export const KPI_SOURCES = [
  { value: 'attendance.punctuality', label: 'Attendance — punctuality %' },
  { value: 'training.compliance', label: 'Training — mandatory compliance' },
  { value: 'his.patient_feedback', label: 'HIS — patient feedback score' },
  { value: 'his.clinical_quality', label: 'HIS — clinical quality indicators' },
];

const kpiLabel = (ref?: string | null) => KPI_SOURCES.find((k) => k.value === ref)?.label ?? ref ?? '';

export function GoalTable({
  goals,
  canUpdateProgress,
  emptyText = 'No goals yet',
  emptyAction,
}: {
  goals: Goal[];
  canUpdateProgress?: boolean;
  emptyText?: string;
  emptyAction?: ReactNode;
}) {
  const [progressFor, setProgressFor] = useState<Goal | null>(null);
  if (!goals.length) return <EmptyState title={emptyText} action={emptyAction} />;
  return (
    <>
      <div className="overflow-x-auto">
        <table className="min-w-full divide-y divide-slate-200 text-sm">
          <thead className="bg-slate-50 text-left text-xs font-semibold uppercase tracking-wide text-ink-muted">
            <tr>
              <th className="px-3 py-2">Goal</th>
              <th className="px-3 py-2">Target</th>
              <th className="px-3 py-2 text-right">Weight</th>
              <th className="px-3 py-2">KPI</th>
              <th className="px-3 py-2">Aligned to</th>
              <th className="px-3 py-2 w-40">Progress</th>
              <th className="px-3 py-2">Due</th>
              {canUpdateProgress && <th className="px-3 py-2" />}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {goals.map((g) => (
              <tr key={g.id} className="align-top">
                <td className="px-3 py-2.5">
                  <p className="font-medium text-ink">{g.title}</p>
                  {g.status === 'proposed' && <Badge tone="amber">Proposed — awaiting manager</Badge>}
                </td>
                <td className="px-3 py-2.5 text-ink-soft">{g.target}</td>
                <td className="px-3 py-2.5 text-right font-medium text-ink">{g.weight}%</td>
                <td className="px-3 py-2.5">
                  {g.kpi_type === 'auto' ? (
                    <div className="space-y-1">
                      <Badge tone="blue">Auto · {kpiLabel(g.kpi_ref)}</Badge>
                      {g.kpi_source_available === false && (
                        <p className="inline-flex items-center gap-1 text-[11px] text-amber-700">
                          <AlertTriangle className="h-3 w-3" aria-hidden /> Source unavailable — manager rating fallback
                        </p>
                      )}
                    </div>
                  ) : (
                    <Badge tone="gray">Manager-rated</Badge>
                  )}
                </td>
                <td className="px-3 py-2.5 text-xs text-ink-soft">
                  {g.aligned_to_title ? (
                    <span className="inline-flex items-center gap-1">
                      <Link2 className="h-3 w-3" aria-hidden />
                      {g.aligned_to_title}
                    </span>
                  ) : (
                    '—'
                  )}
                </td>
                <td className="px-3 py-2.5">
                  <div className="flex items-center gap-2">
                    <ProgressBar value={g.progress} tone={g.progress >= 75 ? 'green' : g.progress >= 40 ? 'blue' : 'amber'} label={`${g.title} progress`} />
                    <span className="w-9 text-right text-xs text-ink-muted">{g.progress}%</span>
                  </div>
                </td>
                <td className="whitespace-nowrap px-3 py-2.5 text-ink-soft">{formatDate(g.due_date)}</td>
                {canUpdateProgress && (
                  <td className="px-3 py-2.5">
                    <Button size="sm" variant="ghost" icon={<TrendingUp className="h-3.5 w-3.5" />} onClick={() => setProgressFor(g)}>
                      Update
                    </Button>
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {progressFor && <ProgressModal goal={progressFor} onClose={() => setProgressFor(null)} />}
    </>
  );
}

function ProgressModal({ goal, onClose }: { goal: Goal; onClose: () => void }) {
  const [v, setV] = useState(goal.progress);
  const m = useGoalProgress();
  return (
    <Modal
      open
      onClose={onClose}
      size="sm"
      title="Update progress"
      description={goal.title}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button loading={m.isPending} onClick={() => m.mutate({ id: goal.id, progress: v }, { onSuccess: onClose })}>
            Save
          </Button>
        </>
      }
    >
      <Field label={`Progress: ${v}%`}>
        <input type="range" min={0} max={100} step={5} value={v} onChange={(e) => setV(Number(e.target.value))} className="w-full accent-blue-600" aria-label="Progress percent" />
      </Field>
    </Modal>
  );
}

const blank = (cycle: Cycle): GoalDraft => ({ title: '', target: '', weight: 0, kpi_type: 'manager_rated', kpi_ref: null, aligned_to: null, due_date: cycle.period_end, description: '' });

/** Edit a whole goal set (weights must total 100%). */
export function GoalSetEditor({
  cycle,
  level,
  employeeId,
  departmentId,
  title,
  existing,
  parentGoals,
  onClose,
}: {
  cycle: Cycle;
  level: GoalLevel;
  employeeId?: string | null;
  departmentId?: string | null;
  title: string;
  existing: Goal[];
  parentGoals: Goal[];
  onClose: () => void;
}) {
  const [rows, setRows] = useState<GoalDraft[]>(() =>
    existing.length
      ? existing.map((g) => ({ id: g.id, title: g.title, description: g.description, target: g.target, weight: g.weight, kpi_type: g.kpi_type, kpi_ref: g.kpi_ref, aligned_to: g.aligned_to, due_date: g.due_date, progress: g.progress }))
      : [blank(cycle)],
  );
  const [err, setErr] = useState<string | null>(null);
  const [fieldErrs, setFieldErrs] = useState<Record<string, string>>({});
  const save = useSaveGoals(onClose);
  const total = rows.reduce((s, r) => s + (Number(r.weight) || 0), 0);
  const locked = cycle.status === 'locked' || cycle.status === 'closed';
  const set = (i: number, patch: Partial<GoalDraft>) => setRows((rs) => rs.map((r, j) => (j === i ? { ...r, ...patch } : r)));

  const submit = () => {
    setErr(null);
    setFieldErrs({});
    save.mutate(
      { cycle_id: cycle.id, level, employee_id: employeeId ?? null, department_id: departmentId ?? null, goals: rows.map((r) => ({ ...r, weight: Number(r.weight) })) },
      {
        onError: (e) => {
          const code = apiErrorCode(e);
          setErr(code === 'CYCLE_LOCKED' ? 'This cycle is locked — goals are read-only.' : apiErrorMessage(e));
          const fe = (e as { response?: { data?: { error?: { field_errors?: Record<string, string> } } } })?.response?.data?.error?.field_errors;
          if (fe) setFieldErrs(fe);
        },
      },
    );
  };

  return (
    <Modal
      open
      onClose={onClose}
      size="xl"
      title={title}
      description={`${cycle.name} · weights must total exactly 100%`}
      footer={
        <>
          <span className="mr-auto">
            <WeightTotal total={total} />
          </span>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={submit} loading={save.isPending} disabled={locked || total !== 100}>
            Save goals
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        {locked && (
          <Alert tone="amber" title="Cycle locked">
            Goals are read-only (CYCLE_LOCKED).
          </Alert>
        )}
        {err && <Alert tone="red">{err}</Alert>}
        {rows.map((r, i) => (
          <div key={i} className="rounded-lg border border-slate-200 p-3">
            <div className="grid grid-cols-1 gap-3 md:grid-cols-12">
              <Field label="Goal" required className="md:col-span-5" error={fieldErrs[`goals.${i}.title`]}>
                <Input value={r.title} onChange={(e) => set(i, { title: e.target.value })} disabled={locked} invalid={!!fieldErrs[`goals.${i}.title`]} />
              </Field>
              <Field label="Target" required className="md:col-span-4" error={fieldErrs[`goals.${i}.target`]}>
                <Input value={r.target} onChange={(e) => set(i, { target: e.target.value })} disabled={locked} placeholder="e.g. ≥ 97% on-time" />
              </Field>
              <Field label="Weight %" required className="md:col-span-2" error={fieldErrs[`goals.${i}.weight`]}>
                <Input type="number" min={0} max={100} value={r.weight} onChange={(e) => set(i, { weight: Number(e.target.value) })} disabled={locked} invalid={total !== 100} />
              </Field>
              <div className="flex items-end md:col-span-1">
                <Button variant="ghost" size="icon" aria-label="Remove goal" disabled={locked || rows.length <= 1} onClick={() => setRows((rs) => rs.filter((_, j) => j !== i))}>
                  <Trash2 className="h-4 w-4" />
                </Button>
              </div>
              <Field label="KPI" className="md:col-span-3">
                <Select
                  value={r.kpi_type}
                  disabled={locked}
                  onChange={(e) => set(i, { kpi_type: e.target.value as GoalDraft['kpi_type'], kpi_ref: e.target.value === 'auto' ? KPI_SOURCES[0]!.value : null })}
                  options={[
                    { value: 'manager_rated', label: 'Manager-rated' },
                    { value: 'auto', label: 'Automatic (data source)' },
                  ]}
                />
              </Field>
              {r.kpi_type === 'auto' && (
                <Field label="Data source" className="md:col-span-3">
                  <Select value={r.kpi_ref ?? ''} disabled={locked} onChange={(e) => set(i, { kpi_ref: e.target.value })} options={KPI_SOURCES} />
                </Field>
              )}
              {level === 'individual' && (
                <Field label="Aligned to" className="md:col-span-4">
                  <Select value={r.aligned_to ?? ''} disabled={locked} placeholder="— Not aligned —" onChange={(e) => set(i, { aligned_to: e.target.value || null })} options={parentGoals.map((g) => ({ value: g.id, label: g.title }))} />
                </Field>
              )}
              <Field label="Due date" required className="md:col-span-2" error={fieldErrs[`goals.${i}.due_date`]}>
                <Input type="date" value={r.due_date} min={cycle.period_start} max={cycle.period_end} disabled={locked} onChange={(e) => set(i, { due_date: e.target.value })} />
              </Field>
              <Field label="Description" className="md:col-span-12">
                <Textarea rows={2} value={r.description ?? ''} disabled={locked} onChange={(e) => set(i, { description: e.target.value })} />
              </Field>
            </div>
          </div>
        ))}
        {!locked && (
          <Button variant="outline" size="sm" icon={<Plus className="h-3.5 w-3.5" />} onClick={() => setRows((rs) => [...rs, blank(cycle)])}>
            Add goal
          </Button>
        )}
      </div>
    </Modal>
  );
}

export function EditGoalsButton({ locked, onClick, label = 'Edit goals' }: { locked: boolean; onClick: () => void; label?: string }) {
  return locked ? (
    <Badge tone="purple" icon={<Lock className="h-3 w-3" aria-hidden />}>
      Locked — read-only
    </Badge>
  ) : (
    <Button size="sm" icon={<Pencil className="h-3.5 w-3.5" />} onClick={onClick}>
      {label}
    </Button>
  );
}
