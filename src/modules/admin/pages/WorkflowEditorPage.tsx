import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  Clock,
  Copy,
  Filter,
  Flag,
  GripVertical,
  History,
  Plus,
  Power,
  RotateCcw,
  Save,
  Send,
  Trash2,
  UserPlus,
  X,
} from 'lucide-react';
import {
  Alert,
  Badge,
  Button,
  Card,
  CardHeader,
  Checkbox,
  ConfirmDialog,
  EmptyState,
  ErrorState,
  Field,
  FormGrid,
  Input,
  Modal,
  PageHeader,
  Select,
  Skeleton,
  Textarea,
} from '@/components/ui';
import { apiErrorMessage } from '@/lib/http';
import { cn, formatDateTime, titleCase, uid } from '@/lib/utils';
import { K, useAdminMutation, useWorkflow, useWorkflowVersions, workflowApi } from '../api';
import { ActiveBadge, AdminCrumbs, ConflictBanner, VersionBadge } from '../components/common';
import { EmployeePicker } from '../components/EmployeePicker';
import { approverLabel, END, OP_LABELS, validateWorkflow, WORKFLOW_ROLES } from '../lib/workflow';
import type { Approver, WorkflowDefinition, WorkflowStep, WorkflowVersion } from '../types';

const ACTIONS = [
  { value: 'none', label: 'None (approval only)' },
  { value: 'payout', label: 'Payout (Finance)' },
  { value: 'notify_hr', label: 'Notify HR / IT' },
  { value: 'create_record', label: 'Create downstream record' },
];

const relink = (steps: WorkflowStep[]) => steps.map((s, i) => ({ ...s, next: i === steps.length - 1 ? END : steps[i + 1]!.id }));

export default function WorkflowEditorPage() {
  const { id } = useParams();
  const nav = useNavigate();
  const wf = useWorkflow(id);
  const versions = useWorkflowVersions(id);
  const [steps, setSteps] = useState<WorkflowStep[]>([]);
  const [baseVersion, setBaseVersion] = useState<number>(0);
  const [selected, setSelected] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);
  const [dragId, setDragId] = useState<string | null>(null);
  const [publishOpen, setPublishOpen] = useState(false);
  const [notes, setNotes] = useState('');
  const [viewVersion, setViewVersion] = useState<WorkflowVersion | null>(null);
  const [restore, setRestore] = useState<WorkflowVersion | null>(null);
  const [toggleActive, setToggleActive] = useState(false);
  const [lastError, setLastError] = useState<unknown>(null);

  // Load server copy into the local draft (and when the server version changes after save/reload).
  useEffect(() => {
    if (wf.data && wf.data.version !== baseVersion) {
      setSteps(wf.data.steps);
      setBaseVersion(wf.data.version);
      setDirty(false);
      setSelected((s) => s ?? wf.data.steps[0]?.id ?? null);
    }
  }, [wf.data, baseVersion]);

  const issues = useMemo(() => validateWorkflow(steps), [steps]);
  const issuesByStep = useMemo(() => {
    const m = new Map<string, string[]>();
    issues.forEach((i) => i.step_id && m.set(i.step_id, [...(m.get(i.step_id) ?? []), i.message]));
    return m;
  }, [issues]);
  const valid = issues.length === 0;

  const update = (next: WorkflowStep[]) => {
    setSteps(next);
    setDirty(true);
  };
  const patchStep = (sid: string, p: Partial<WorkflowStep>) => update(steps.map((s) => (s.id === sid ? { ...s, ...p } : s)));

  const inv = [K.workflows];
  const save = useAdminMutation((v: { steps: WorkflowStep[]; version: number }) => workflowApi.save(id!, v), {
    invalidate: inv,
    success: 'Draft saved',
    quietCodes: ['INVALID_WORKFLOW'],
    onError: setLastError,
    onSuccess: () => setLastError(null),
  });
  const publish = useAdminMutation(
    async () => {
      let version = baseVersion;
      if (dirty) version = (await workflowApi.save(id!, { steps, version })).version;
      return workflowApi.publish(id!, { version, notes: notes || undefined });
    },
    {
      invalidate: inv,
      success: (w) => `Published version ${w.published_version}`,
      quietCodes: ['INVALID_WORKFLOW'],
      onError: setLastError,
      onSuccess: () => {
        setLastError(null);
        setPublishOpen(false);
        setNotes('');
      },
    },
  );
  const restoreM = useAdminMutation((v: WorkflowVersion) => workflowApi.restore(id!, { version: baseVersion, restore_version: v.version }), {
    invalidate: inv,
    success: (_, v) => `Version ${v.version} restored into the draft — review and publish`,
    onSuccess: () => {
      setRestore(null);
      setViewVersion(null);
    },
  });
  const activeM = useAdminMutation((w: WorkflowDefinition) => workflowApi.save(id!, { active: !w.active, version: baseVersion }), {
    invalidate: inv,
    success: (w) => (w.active ? 'Workflow activated' : 'Workflow deactivated'),
    onSuccess: () => setToggleActive(false),
  });

  if (wf.isLoading) return <Skeleton className="h-96 w-full" />;
  if (wf.error || !wf.data)
    return (
      <Card>
        <ErrorState message={apiErrorMessage(wf.error)} onRetry={() => wf.refetch()} />
      </Card>
    );
  const w = wf.data;
  const sel = steps.find((s) => s.id === selected) ?? null;

  const addStep = () => {
    const s: WorkflowStep = { id: uid('s'), name: `Step ${steps.length + 1}`, approvers: [{ type: 'role', role: 'hr_manager' }], mode: 'any', condition: null, escalation: null, next: END, action: 'none' };
    update(relink([...steps, s]));
    setSelected(s.id);
  };
  const removeStep = (sid: string) => {
    const next = relink(steps.filter((s) => s.id !== sid));
    update(next);
    setSelected(next[0]?.id ?? null);
  };
  const move = (sid: string, dir: -1 | 1) => {
    const i = steps.findIndex((s) => s.id === sid);
    const j = i + dir;
    if (j < 0 || j >= steps.length) return;
    const next = [...steps];
    [next[i], next[j]] = [next[j]!, next[i]!];
    update(relink(next));
  };
  const dropOn = (targetId: string) => {
    if (!dragId || dragId === targetId) return;
    const from = steps.findIndex((s) => s.id === dragId);
    const to = steps.findIndex((s) => s.id === targetId);
    const next = [...steps];
    const [m] = next.splice(from, 1);
    next.splice(to, 0, m!);
    update(relink(next));
    setDragId(null);
  };

  const serverIssues = (lastError as any)?.response?.data?.error?.field_errors as Record<string, string> | undefined;

  return (
    <div>
      <PageHeader
        breadcrumbs={<AdminCrumbs items={[{ label: 'Workflows', to: '/admin/workflows' }, { label: w.name }]} />}
        title={
          <span className="flex flex-wrap items-center gap-2">
            {w.name}
            <VersionBadge version={w.published_version} />
            {(dirty || w.has_unpublished_changes) && <Badge tone="amber">{dirty ? 'Unsaved changes' : 'Draft not published'}</Badge>}
            <ActiveBadge active={w.active} />
          </span>
        }
        subtitle={
          <span>
            <span className="font-mono">{w.key}</span> · applies to {titleCase(w.applies_to)} · {w.in_flight} request(s) in flight
          </span>
        }
        actions={
          <>
            <Button variant="ghost" icon={<Power className="h-4 w-4" />} onClick={() => setToggleActive(true)}>
              {w.active ? 'Deactivate' : 'Activate'}
            </Button>
            <Button variant="outline" icon={<Save className="h-4 w-4" />} disabled={!dirty || !valid} loading={save.isPending} onClick={() => save.mutate({ steps, version: baseVersion })}>
              Save draft
            </Button>
            <Button icon={<Send className="h-4 w-4" />} disabled={!valid || (!dirty && !w.has_unpublished_changes)} onClick={() => setPublishOpen(true)} title={!valid ? 'Fix validation issues first' : undefined}>
              Publish
            </Button>
          </>
        }
      />
      <ConflictBanner error={lastError} invalidate={inv} onReload={() => setBaseVersion(0)} />
      {serverIssues && !valid && (
        <Alert tone="red" title="INVALID_WORKFLOW — the server rejected this definition" className="mb-4">
          <ul className="list-disc pl-5">
            {Object.values(serverIssues).map((m) => (
              <li key={m}>{m}</li>
            ))}
          </ul>
        </Alert>
      )}

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,1fr)_420px]">
        {/* Visual flow */}
        <div className="space-y-4">
          <Card>
            <CardHeader
              title="Route"
              subtitle="Drag cards or use the arrow buttons to reorder (re-links steps in order). Select a step to edit it."
              actions={
                <Button size="sm" variant="outline" icon={<Plus className="h-3.5 w-3.5" />} onClick={addStep}>
                  Add step
                </Button>
              }
            />
            <div className="flex flex-col items-center">
              <div className="flex items-center gap-2 rounded-full bg-slate-100 px-3 py-1 text-xs font-medium text-ink-soft">
                <Flag className="h-3.5 w-3.5" aria-hidden /> Request submitted
              </div>
              {steps.length === 0 && <EmptyState title="No steps" description="Add the first approval step." action={<Button size="sm" onClick={addStep}>Add step</Button>} />}
              {steps.map((s, i) => {
                const stepIssues = issuesByStep.get(s.id);
                const nonLinear = s.next !== (i === steps.length - 1 ? END : steps[i + 1]!.id);
                return (
                  <div key={s.id} className="flex w-full flex-col items-center">
                    <div className="h-5 w-px bg-slate-300" aria-hidden />
                    <ArrowDown className="-mt-1 h-3 w-3 text-slate-400" aria-hidden />
                    <div
                      draggable
                      onDragStart={() => setDragId(s.id)}
                      onDragOver={(e) => e.preventDefault()}
                      onDrop={() => dropOn(s.id)}
                      role="button"
                      tabIndex={0}
                      aria-pressed={selected === s.id}
                      aria-label={`Step ${i + 1}: ${s.name}`}
                      onClick={() => setSelected(s.id)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          setSelected(s.id);
                        }
                        if (e.altKey && e.key === 'ArrowUp') move(s.id, -1);
                        if (e.altKey && e.key === 'ArrowDown') move(s.id, 1);
                      }}
                      className={cn(
                        'w-full max-w-xl cursor-pointer rounded-xl border bg-white p-3 text-left shadow-sm transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500',
                        selected === s.id ? 'border-brand-400 ring-1 ring-brand-300' : 'border-slate-200 hover:border-brand-200',
                        stepIssues && 'border-red-300',
                        dragId === s.id && 'opacity-50',
                      )}
                    >
                      <div className="flex items-start gap-2">
                        <GripVertical className="mt-0.5 h-4 w-4 shrink-0 cursor-grab text-slate-400" aria-hidden />
                        <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-brand-600 text-xs font-semibold text-white">{i + 1}</span>
                        <div className="min-w-0 flex-1">
                          <p className="font-medium text-ink">{s.name || 'Unnamed step'}</p>
                          <div className="mt-1 flex flex-wrap gap-1">
                            {s.approvers.map((a, ai) => (
                              <Badge key={ai} tone="blue">
                                {approverLabel(a)}
                              </Badge>
                            ))}
                            {s.approvers.length > 1 && <Badge tone="purple">{s.mode === 'all' ? 'Parallel — all must approve' : 'Any one approves'}</Badge>}
                          </div>
                          <div className="mt-1.5 flex flex-wrap gap-x-3 gap-y-1 text-xs text-ink-muted">
                            {s.condition && (
                              <span className="inline-flex items-center gap-1">
                                <Filter className="h-3 w-3" aria-hidden /> Only if {w.condition_fields.find((f) => f.field === s.condition!.field)?.label ?? s.condition.field} {OP_LABELS[s.condition.op]} {s.condition.value}
                              </span>
                            )}
                            {s.escalation && (
                              <span className="inline-flex items-center gap-1">
                                <Clock className="h-3 w-3" aria-hidden /> Escalate after {s.escalation.after_hours}h → {approverLabel({ type: 'role', role: s.escalation.to_role })}
                              </span>
                            )}
                            {s.action && s.action !== 'none' && <Badge tone="teal">Action: {titleCase(s.action)}</Badge>}
                            {nonLinear && (
                              <span className="inline-flex items-center gap-1 text-amber-700">
                                Next → {s.next === END ? 'END' : steps.find((x) => x.id === s.next)?.name ?? 'missing step'}
                              </span>
                            )}
                          </div>
                          {stepIssues && (
                            <ul className="mt-1.5 space-y-0.5 text-xs text-red-600">
                              {stepIssues.map((m) => (
                                <li key={m} className="flex gap-1">
                                  <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" aria-hidden />
                                  {m}
                                </li>
                              ))}
                            </ul>
                          )}
                        </div>
                        <div className="flex flex-col gap-0.5">
                          <Button size="icon" variant="ghost" className="h-7 w-7" aria-label="Move up" disabled={i === 0} onClick={(e) => (e.stopPropagation(), move(s.id, -1))}>
                            <ArrowUp className="h-3.5 w-3.5" />
                          </Button>
                          <Button size="icon" variant="ghost" className="h-7 w-7" aria-label="Move down" disabled={i === steps.length - 1} onClick={(e) => (e.stopPropagation(), move(s.id, 1))}>
                            <ArrowDown className="h-3.5 w-3.5" />
                          </Button>
                        </div>
                      </div>
                    </div>
                  </div>
                );
              })}
              <div className="h-5 w-px bg-slate-300" aria-hidden />
              <div className={cn('flex items-center gap-2 rounded-full px-3 py-1 text-xs font-medium', valid ? 'bg-emerald-50 text-emerald-700' : 'bg-slate-100 text-ink-soft')}>
                <CheckCircle2 className="h-3.5 w-3.5" aria-hidden /> END — request approved
              </div>
            </div>
          </Card>

          <Card>
            <CardHeader title="Validation" subtitle="Acyclic · valid roles · every step reachable · route reaches END" />
            {valid ? (
              <Alert tone="green">Definition is valid and can be published.</Alert>
            ) : (
              <ul className="space-y-1.5">
                {issues.map((iss, idx) => (
                  <li key={idx}>
                    <button className="flex w-full items-start gap-2 rounded-md p-1.5 text-left text-sm text-red-700 hover:bg-red-50" onClick={() => iss.step_id && setSelected(iss.step_id)}>
                      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
                      {iss.message}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>

        {/* Inspector + history */}
        <div className="space-y-4">
          {sel ? (
            <StepInspector
              key={sel.id}
              step={sel}
              steps={steps}
              conditionFields={w.condition_fields}
              onChange={(p) => patchStep(sel.id, p)}
              onRemove={() => removeStep(sel.id)}
              onDuplicate={() => {
                const copy = { ...sel, id: uid('s'), name: `${sel.name} (copy)` };
                const i = steps.findIndex((s) => s.id === sel.id);
                const next = [...steps];
                next.splice(i + 1, 0, copy);
                update(relink(next));
                setSelected(copy.id);
              }}
            />
          ) : (
            <Card>
              <EmptyState title="Select a step" description="Choose a step in the route to edit approvers, conditions and escalation." />
            </Card>
          )}
          <Card>
            <CardHeader title="Version history" subtitle="Published versions are immutable." />
            {versions.isLoading ? (
              <Skeleton className="h-24 w-full" />
            ) : versions.error ? (
              <ErrorState message={apiErrorMessage(versions.error)} onRetry={() => versions.refetch()} />
            ) : !versions.data?.length ? (
              <EmptyState icon={History} title="Never published" description="Publish to create version 1." />
            ) : (
              <ol className="space-y-2">
                {versions.data.map((v) => (
                  <li key={v.id} className="flex items-start justify-between gap-2 rounded-lg border border-slate-100 p-2.5">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <VersionBadge version={v.version} />
                        {v.version === w.published_version && <Badge tone="green">Current</Badge>}
                      </div>
                      <p className="mt-1 text-xs text-ink-muted">
                        {formatDateTime(v.published_at)} · {v.published_by_name}
                      </p>
                      {v.notes && <p className="mt-0.5 text-xs text-ink-soft">{v.notes}</p>}
                    </div>
                    <Button size="sm" variant="ghost" onClick={() => setViewVersion(v)}>
                      View
                    </Button>
                  </li>
                ))}
              </ol>
            )}
          </Card>
        </div>
      </div>

      <Modal
        open={publishOpen}
        onClose={() => setPublishOpen(false)}
        title={`Publish version ${(w.published_version ?? 0) + 1}?`}
        footer={
          <>
            <Button variant="outline" onClick={() => setPublishOpen(false)}>
              Cancel
            </Button>
            <Button loading={publish.isPending} onClick={() => publish.mutate(undefined)} icon={<Send className="h-4 w-4" />}>
              Publish
            </Button>
          </>
        }
      >
        <div className="space-y-3 text-sm text-ink-soft">
          <p>New {titleCase(w.applies_to).toLowerCase()} requests will follow this route immediately.</p>
          {w.in_flight > 0 && <Alert tone="blue">{w.in_flight} request(s) already in flight keep the version they started with.</Alert>}
          {dirty && <Alert tone="amber">Unsaved changes will be saved first.</Alert>}
          <Field label="Release note" hint="Optional — shown in version history.">
            <Textarea value={notes} onChange={(e) => setNotes(e.target.value)} rows={2} />
          </Field>
        </div>
      </Modal>

      <Modal
        open={!!viewVersion}
        onClose={() => setViewVersion(null)}
        size="lg"
        title={`Version ${viewVersion?.version}`}
        description={viewVersion ? `Published ${formatDateTime(viewVersion.published_at)} by ${viewVersion.published_by_name}` : undefined}
        footer={
          <>
            <Button variant="outline" onClick={() => setViewVersion(null)}>
              Close
            </Button>
            <Button variant="secondary" icon={<RotateCcw className="h-4 w-4" />} onClick={() => viewVersion && setRestore(viewVersion)}>
              Restore into draft
            </Button>
          </>
        }
      >
        <ol className="space-y-2">
          {viewVersion?.steps.map((s, i) => (
            <li key={s.id} className="rounded-lg border border-slate-200 p-3 text-sm">
              <p className="font-medium text-ink">
                {i + 1}. {s.name}
              </p>
              <p className="text-xs text-ink-muted">
                {s.approvers.map(approverLabel).join(s.mode === 'all' ? ' + ' : ' / ')}
                {s.condition && ` · if ${s.condition.field} ${OP_LABELS[s.condition.op]} ${s.condition.value}`}
                {s.escalation && ` · escalate after ${s.escalation.after_hours}h`}
                {s.action && s.action !== 'none' && ` · ${titleCase(s.action)}`}
              </p>
            </li>
          ))}
        </ol>
      </Modal>

      <ConfirmDialog
        open={!!restore}
        onClose={() => setRestore(null)}
        onConfirm={() => restore && restoreM.mutate(restore)}
        loading={restoreM.isPending}
        title={`Restore version ${restore?.version} into the draft?`}
        message={dirty ? 'Your unsaved changes will be discarded. The restored route becomes the draft; publish to make it live.' : 'The restored route becomes the draft; publish to make it live.'}
        confirmLabel="Restore"
      />
      <ConfirmDialog
        open={toggleActive}
        onClose={() => setToggleActive(false)}
        onConfirm={() => activeM.mutate(w)}
        loading={activeM.isPending}
        tone={w.active ? 'danger' : 'success'}
        title={w.active ? `Deactivate ${w.name}?` : `Activate ${w.name}?`}
        message={w.active ? `New ${titleCase(w.applies_to).toLowerCase()} requests cannot start this workflow (modules fall back to their default route). ${w.in_flight} in-flight request(s) complete on their current version.` : 'New requests will use the published version.'}
        confirmLabel={w.active ? 'Deactivate' : 'Activate'}
      />
      <div className="mt-4">
        <Button variant="ghost" onClick={() => nav('/admin/workflows')}>
          ← Back to workflows
        </Button>
      </div>
    </div>
  );
}

function StepInspector({
  step,
  steps,
  conditionFields,
  onChange,
  onRemove,
  onDuplicate,
}: {
  step: WorkflowStep;
  steps: WorkflowStep[];
  conditionFields: { field: string; label: string }[];
  onChange: (p: Partial<WorkflowStep>) => void;
  onRemove: () => void;
  onDuplicate: () => void;
}) {
  const setApprover = (i: number, a: Partial<Approver>) => onChange({ approvers: step.approvers.map((x, xi) => (xi === i ? { ...x, ...a } : x)) });
  const roleOptions = WORKFLOW_ROLES;
  return (
    <Card>
      <CardHeader
        title="Step settings"
        actions={
          <>
            <Button size="icon" variant="ghost" aria-label="Duplicate step" onClick={onDuplicate}>
              <Copy className="h-4 w-4" />
            </Button>
            <Button size="icon" variant="ghost" aria-label="Remove step" onClick={onRemove} disabled={steps.length <= 1}>
              <Trash2 className="h-4 w-4 text-red-600" />
            </Button>
          </>
        }
      />
      <div className="space-y-4">
        <Field label="Step name" required>
          <Input value={step.name} onChange={(e) => onChange({ name: e.target.value })} invalid={!step.name.trim()} />
        </Field>

        <div>
          <p className="mb-1.5 text-xs font-medium text-ink-soft">Approvers</p>
          <div className="space-y-2">
            {step.approvers.map((a, i) => (
              <div key={i} className="rounded-lg border border-slate-200 p-2">
                <div className="flex gap-2">
                  <Select
                    aria-label="Approver type"
                    value={a.type}
                    onChange={(e) => setApprover(i, { type: e.target.value as Approver['type'], role: e.target.value === 'role' ? a.role ?? 'hr_manager' : null, user_id: null, user_name: null })}
                    options={[
                      { value: 'manager', label: 'Reporting manager' },
                      { value: 'department_head', label: 'Department head' },
                      { value: 'role', label: 'By role' },
                      { value: 'specific_user', label: 'Specific person' },
                    ]}
                  />
                  <Button size="icon" variant="ghost" aria-label="Remove approver" onClick={() => onChange({ approvers: step.approvers.filter((_, xi) => xi !== i) })}>
                    <X className="h-4 w-4" />
                  </Button>
                </div>
                {a.type === 'role' && (
                  <Select className="mt-2" aria-label="Approver role" value={a.role ?? ''} onChange={(e) => setApprover(i, { role: e.target.value })} placeholder="Select role" options={roleOptions} invalid={!a.role} />
                )}
                {a.type === 'specific_user' && (
                  <div className="mt-2">
                    <EmployeePicker value={a.user_id} onChange={(uid2, name) => setApprover(i, { user_id: uid2, user_name: name ?? null })} invalid={!a.user_id} />
                  </div>
                )}
              </div>
            ))}
            <Button size="sm" variant="outline" icon={<UserPlus className="h-3.5 w-3.5" />} onClick={() => onChange({ approvers: [...step.approvers, { type: 'role', role: 'hr_manager' }] })}>
              Add approver
            </Button>
          </div>
          {step.approvers.length > 1 && (
            <Field label="When several approvers" className="mt-3">
              <Select
                value={step.mode}
                onChange={(e) => onChange({ mode: e.target.value as WorkflowStep['mode'] })}
                options={[
                  { value: 'any', label: 'Any one of them (first decision wins)' },
                  { value: 'all', label: 'Parallel — all must approve' },
                ]}
              />
            </Field>
          )}
        </div>

        <div className="rounded-lg border border-slate-200 p-3">
          <Checkbox
            checked={!!step.condition}
            onChange={(e) => onChange({ condition: e.target.checked ? { field: conditionFields[0]?.field ?? 'amount', op: 'gt', value: '' } : null })}
            label="Run this step only when a condition holds"
          />
          {step.condition && (
            <FormGrid cols={3} className="mt-3">
              <Select aria-label="Condition field" value={step.condition.field} onChange={(e) => onChange({ condition: { ...step.condition!, field: e.target.value } })} options={(conditionFields.length ? conditionFields : [{ field: 'amount', label: 'Amount' }]).map((f) => ({ value: f.field, label: f.label }))} />
              <Select aria-label="Operator" value={step.condition.op} onChange={(e) => onChange({ condition: { ...step.condition!, op: e.target.value as any } })} options={Object.entries(OP_LABELS).map(([value, label]) => ({ value, label }))} />
              <Input aria-label="Condition value" inputMode="decimal" value={step.condition.value} onChange={(e) => onChange({ condition: { ...step.condition!, value: e.target.value } })} invalid={!step.condition.value} placeholder="10000" />
            </FormGrid>
          )}
          <p className="mt-2 text-xs text-ink-muted">If the condition is false the step is skipped and the request moves to the next step.</p>
        </div>

        <div className="rounded-lg border border-slate-200 p-3">
          <Checkbox checked={!!step.escalation} onChange={(e) => onChange({ escalation: e.target.checked ? { after_hours: 48, to_role: 'hr_manager' } : null })} label="Escalate if not decided in time (SLA)" />
          {step.escalation && (
            <FormGrid className="mt-3">
              <Field label="After (hours)">
                <Input type="number" min={1} value={step.escalation.after_hours} onChange={(e) => onChange({ escalation: { ...step.escalation!, after_hours: Number(e.target.value) } })} invalid={!(step.escalation.after_hours > 0)} />
              </Field>
              <Field label="Escalate to">
                <Select value={step.escalation.to_role} onChange={(e) => onChange({ escalation: { ...step.escalation!, to_role: e.target.value } })} options={roleOptions} />
              </Field>
            </FormGrid>
          )}
        </div>

        <FormGrid>
          <Field label="On approval go to" hint="Re-ordering re-links steps in sequence.">
            <Select value={step.next} onChange={(e) => onChange({ next: e.target.value })} options={[...steps.filter((s) => s.id !== step.id).map((s, i) => ({ value: s.id, label: `${steps.indexOf(s) + 1 || i + 1}. ${s.name}` })), { value: END, label: 'END (approved)' }]} />
          </Field>
          <Field label="Action on completion">
            <Select value={step.action ?? 'none'} onChange={(e) => onChange({ action: e.target.value as WorkflowStep['action'] })} options={ACTIONS} />
          </Field>
        </FormGrid>
        <p className="text-xs text-ink-muted">A rejection at any step ends the request as rejected. Self-approval is always blocked by the engine.</p>
      </div>
    </Card>
  );
}
