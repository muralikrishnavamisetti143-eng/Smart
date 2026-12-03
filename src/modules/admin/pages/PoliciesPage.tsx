import { useMemo, useState } from 'react';
import { CalendarClock, GitCompareArrows, History, Layers, Lock, Pencil, Plus, Search, Undo2 } from 'lucide-react';
import {
  Alert,
  Badge,
  Button,
  Card,
  CardHeader,
  Checkbox,
  ConfirmDialog,
  Drawer,
  EmptyState,
  ErrorState,
  Field,
  FormGrid,
  Input,
  Modal,
  PageHeader,
  Select,
  Skeleton,
  StatusBadge,
  Tabs,
  Textarea,
} from '@/components/ui';
import { toOptions, useDepartments, useFacilities, useGrades } from '@/api/lookups';
import { apiErrorCode, apiErrorMessage } from '@/lib/http';
import { cn, dayjs, formatDate } from '@/lib/utils';
import { fieldErrorsOf, K, policyApi, useAdminMutation, usePolicies, usePolicyMeta, useResolvePolicy } from '../api';
import { AdminCrumbs, ConflictBanner, SectionSkeleton, today, VersionBadge } from '../components/common';
import { EmployeePicker } from '../components/EmployeePicker';
import { formatPolicyValue, POLICY_AREAS, SCOPE_LABELS, SCOPE_PRECEDENCE } from '../lib/policy';
import type { Policy, PolicyArea, PolicyDefinition, PolicyFieldDef, PolicyScope, PolicyValue } from '../types';

const SCOPE_TONE: Record<PolicyScope, 'gray' | 'blue' | 'purple' | 'teal'> = { group: 'gray', facility: 'blue', grade: 'purple', department: 'teal' };

export default function PoliciesPage() {
  const meta = usePolicyMeta();
  const [area, setArea] = useState<PolicyArea>('attendance');
  const policies = usePolicies({ area });
  const [resolveOpen, setResolveOpen] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const [editor, setEditor] = useState<{ def: PolicyDefinition; base: Policy | null; mode: 'new_version' | 'edit' | 'override' } | null>(null);
  const [withdraw, setWithdraw] = useState<Policy | null>(null);

  const withdrawM = useAdminMutation((p: Policy) => policyApi.update(p.id, { status: 'inactive', version: p.version, updated_at: p.updated_at }), {
    invalidate: [K.policies],
    success: 'Policy version withdrawn',
    onSuccess: () => setWithdraw(null),
  });

  const defs = (meta.data?.definitions ?? []).filter((d) => d.area === area);
  const lockedThrough = meta.data?.locked_through ?? null;

  return (
    <div>
      <PageHeader
        breadcrumbs={<AdminCrumbs items={[{ label: 'Policies' }]} />}
        title="Policy engine"
        subtitle="Rules are defined at group level and overridden by facility, grade or department. The most specific level wins, field by field. Changes are effective-dated and never rewrite history."
        actions={
          <Button variant="outline" icon={<Search className="h-4 w-4" />} onClick={() => setResolveOpen(true)}>
            Resolve for…
          </Button>
        }
      />
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <div className="flex flex-wrap items-center gap-1 text-xs text-ink-muted">
          <Layers className="h-3.5 w-3.5" aria-hidden /> Precedence:
          {SCOPE_PRECEDENCE.map((s, i) => (
            <span key={s} className="flex items-center gap-1">
              <Badge tone={SCOPE_TONE[s]}>{SCOPE_LABELS[s]}</Badge>
              {i < SCOPE_PRECEDENCE.length - 1 && <span aria-hidden>→</span>}
            </span>
          ))}
          <span>(right-most wins)</span>
        </div>
        {lockedThrough && (
          <Badge tone="purple" icon={<Lock className="h-3 w-3" aria-hidden />}>
            Locked through {formatDate(lockedThrough)}
          </Badge>
        )}
        <div className="ml-auto">
          <Checkbox checked={showHistory} onChange={(e) => setShowHistory(e.target.checked)} label="Show superseded & withdrawn versions" />
        </div>
      </div>
      <Tabs className="mb-4" value={area} onChange={(k) => setArea(k as PolicyArea)} tabs={POLICY_AREAS.map((a) => ({ key: a.value, label: a.label }))} />

      {meta.error || policies.error ? (
        <Card>
          <ErrorState message={apiErrorMessage(meta.error ?? policies.error)} onRetry={() => (meta.refetch(), policies.refetch())} />
        </Card>
      ) : meta.isLoading || policies.isLoading ? (
        <div className="space-y-4">
          <SectionSkeleton />
          <SectionSkeleton />
        </div>
      ) : (
        <div className="space-y-4">
          {defs.map((def) => (
            <PolicyCard
              key={def.key}
              def={def}
              policies={(policies.data ?? []).filter((p) => p.key === def.key && (showHistory || ['active', 'scheduled'].includes(p.status)))}
              onNewVersion={(base) => setEditor({ def, base, mode: 'new_version' })}
              onEdit={(base) => setEditor({ def, base, mode: 'edit' })}
              onOverride={() => setEditor({ def, base: null, mode: 'override' })}
              onWithdraw={setWithdraw}
            />
          ))}
        </div>
      )}

      {editor && <PolicyEditor {...editor} lockedThrough={lockedThrough} allPolicies={policies.data ?? []} onClose={() => setEditor(null)} />}
      <ResolveDrawer open={resolveOpen} onClose={() => setResolveOpen(false)} definitions={meta.data?.definitions ?? []} />
      <ConfirmDialog
        open={!!withdraw}
        onClose={() => setWithdraw(null)}
        onConfirm={() => withdraw && withdrawM.mutate(withdraw)}
        loading={withdrawM.isPending}
        tone="danger"
        confirmLabel="Withdraw"
        title={`Withdraw ${withdraw?.scope_label} (v${withdraw?.version})?`}
        message={
          withdraw?.status === 'scheduled'
            ? `The scheduled change for ${formatDate(withdraw.effective_from)} will not take effect.`
            : 'Employees in this scope fall back to the next broader level from now on. Past calculations are not changed.'
        }
      />
    </div>
  );
}

function PolicyCard({
  def,
  policies,
  onNewVersion,
  onEdit,
  onOverride,
  onWithdraw,
}: {
  def: PolicyDefinition;
  policies: Policy[];
  onNewVersion: (p: Policy) => void;
  onEdit: (p: Policy) => void;
  onOverride: () => void;
  onWithdraw: (p: Policy) => void;
}) {
  const rank = (s: PolicyScope) => SCOPE_PRECEDENCE.indexOf(s);
  const sorted = [...policies].sort((a, b) => rank(a.scope) - rank(b.scope) || a.scope_label.localeCompare(b.scope_label) || (a.effective_from < b.effective_from ? 1 : -1));
  return (
    <Card>
      <CardHeader
        title={def.label}
        subtitle={def.description}
        actions={
          <Button size="sm" variant="outline" icon={<Plus className="h-3.5 w-3.5" />} onClick={onOverride}>
            Add override
          </Button>
        }
      />
      <p className="mb-3 text-xs text-ink-muted">Overridable at: {def.overridable_at.map((s) => SCOPE_LABELS[s]).join(', ')}</p>
      {!sorted.length ? (
        <EmptyState title="No group default yet" description="Create the group default first; overrides inherit from it." action={<Button size="sm" onClick={onOverride}>Create</Button>} />
      ) : (
        <div className="overflow-x-auto">
          <table className="min-w-full text-sm">
            <thead>
              <tr className="border-b border-slate-200 text-left text-xs uppercase tracking-wide text-ink-muted">
                <th className="py-2 pr-3 font-semibold">Scope</th>
                <th className="py-2 pr-3 font-semibold">Values set at this level</th>
                <th className="py-2 pr-3 font-semibold">Effective</th>
                <th className="py-2 pr-3 font-semibold">Status</th>
                <th className="py-2 font-semibold">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {sorted.map((p) => (
                <tr key={p.id} className={cn(['superseded', 'inactive'].includes(p.status) && 'opacity-60')}>
                  <td className="py-2.5 pr-3 align-top">
                    <div style={{ paddingLeft: rank(p.scope) * 12 }} className="flex flex-col gap-1">
                      <Badge tone={SCOPE_TONE[p.scope]}>{SCOPE_LABELS[p.scope]}</Badge>
                      {p.scope !== 'group' && <span className="text-xs text-ink-soft">{p.scope_label.split(' · ')[1]}</span>}
                    </div>
                  </td>
                  <td className="py-2.5 pr-3 align-top">
                    <div className="flex max-w-xl flex-wrap gap-1">
                      {def.fields
                        .filter((f) => p.value[f.name] !== undefined && p.value[f.name] !== '')
                        .map((f) => (
                          <span key={f.name} className="rounded-md bg-slate-50 px-2 py-0.5 text-xs text-ink-soft ring-1 ring-inset ring-slate-200">
                            {f.label}: <strong className="text-ink">{formatPolicyValue(p.value[f.name], f.unit)}</strong>
                          </span>
                        ))}
                    </div>
                    {p.notes && <p className="mt-1 text-xs italic text-ink-muted">{p.notes}</p>}
                  </td>
                  <td className="whitespace-nowrap py-2.5 pr-3 align-top text-xs">
                    <div className="flex items-center gap-1.5">
                      <VersionBadge version={p.version} />
                      {formatDate(p.effective_from)}
                    </div>
                  </td>
                  <td className="py-2.5 pr-3 align-top">
                    <StatusBadge status={p.status === 'inactive' ? 'withdrawn' : p.status} />
                  </td>
                  <td className="py-2.5 align-top">
                    <div className="flex justify-end gap-1">
                      {p.status === 'scheduled' && (
                        <Button size="sm" variant="ghost" icon={<Pencil className="h-3.5 w-3.5" />} onClick={() => onEdit(p)}>
                          Edit
                        </Button>
                      )}
                      {p.status === 'active' && (
                        <Button size="sm" variant="ghost" icon={<CalendarClock className="h-3.5 w-3.5" />} onClick={() => onNewVersion(p)}>
                          New version
                        </Button>
                      )}
                      {(p.status === 'scheduled' || (p.status === 'active' && p.scope !== 'group')) && (
                        <Button size="sm" variant="ghost" icon={<Undo2 className="h-3.5 w-3.5" />} onClick={() => onWithdraw(p)}>
                          Withdraw
                        </Button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}

/* ------------------------------------------------------------------ */
/* Editor                                                              */
/* ------------------------------------------------------------------ */
function FieldInput({ f, value, onChange, disabled, error }: { f: PolicyFieldDef; value: unknown; onChange: (v: string | number | boolean) => void; disabled?: boolean; error?: string }) {
  if (f.type === 'boolean') {
    return (
      <Select
        value={value === undefined || value === '' ? '' : value ? 'true' : 'false'}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value === 'true')}
        placeholder="—"
        options={[
          { value: 'true', label: 'Yes' },
          { value: 'false', label: 'No' },
        ]}
        invalid={!!error}
      />
    );
  }
  if (f.type === 'select') return <Select value={String(value ?? '')} disabled={disabled} onChange={(e) => onChange(e.target.value)} placeholder="—" options={f.options ?? []} invalid={!!error} />;
  return (
    <div className="flex items-center gap-2">
      <Input
        type={f.type === 'number' ? 'number' : f.type === 'time' ? 'time' : 'text'}
        inputMode={f.type === 'decimal' ? 'decimal' : undefined}
        min={f.min}
        max={f.max}
        value={value === undefined ? '' : String(value)}
        disabled={disabled}
        onChange={(e) => onChange(f.type === 'number' ? (e.target.value === '' ? '' : Number(e.target.value)) : e.target.value)}
        invalid={!!error}
      />
      {f.unit && <span className="shrink-0 text-xs text-ink-muted">{f.unit}</span>}
    </div>
  );
}

function PolicyEditor({
  def,
  base,
  mode,
  lockedThrough,
  allPolicies,
  onClose,
}: {
  def: PolicyDefinition;
  base: Policy | null;
  mode: 'new_version' | 'edit' | 'override';
  lockedThrough: string | null;
  allPolicies: Policy[];
  onClose: () => void;
}) {
  const facs = useFacilities();
  const deps = useDepartments();
  const grades = useGrades();
  const hasGroup = allPolicies.some((p) => p.key === def.key && p.scope === 'group' && p.status !== 'inactive');
  const [scope, setScope] = useState<PolicyScope>(base?.scope ?? (hasGroup ? (def.overridable_at.find((s) => s !== 'group') ?? 'group') : 'group'));
  const [scopeRef, setScopeRef] = useState<string>(base?.scope_ref ?? '');
  const minDate = lockedThrough ? dayjs(lockedThrough).add(1, 'day').format('YYYY-MM-DD') : today();
  const defaultDate = dayjs().add(1, 'month').startOf('month').format('YYYY-MM-DD');
  const [effective, setEffective] = useState<string>(mode === 'edit' && base ? base.effective_from : dayjs(defaultDate).isBefore(minDate) ? minDate : defaultDate);
  const [value, setValue] = useState<PolicyValue>({ ...(base?.value ?? {}) });
  const [overridden, setOverridden] = useState<Set<string>>(new Set(Object.keys(base?.value ?? {})));
  const [notes, setNotes] = useState(mode === 'edit' ? base?.notes ?? '' : '');
  const [fe, setFe] = useState<Record<string, string>>({});
  const [err, setErr] = useState<unknown>(null);

  const isGroup = scope === 'group';
  const refOptions = scope === 'facility' ? toOptions(facs.data) : scope === 'department' ? toOptions(deps.data, true) : scope === 'grade' ? (grades.data ?? []).map((g) => ({ value: g.id, label: `${g.code} — ${g.name}` })) : [];
  const groupPolicy = allPolicies.find((p) => p.key === def.key && p.scope === 'group' && p.status === 'active');
  const latestVersion = Math.max(0, ...allPolicies.filter((p) => p.key === def.key && p.scope === scope && (p.scope_ref ?? '') === (isGroup ? '' : scopeRef)).map((p) => p.version));

  const save = useAdminMutation(
    () => {
      const out: PolicyValue = {};
      def.fields.forEach((f) => {
        if ((isGroup || overridden.has(f.name)) && value[f.name] !== undefined && value[f.name] !== '') out[f.name] = value[f.name]!;
      });
      if (mode === 'edit' && base) return policyApi.update(base.id, { value: out, effective_from: effective, notes, version: base.version, updated_at: base.updated_at });
      return policyApi.create({ key: def.key, scope, scope_ref: isGroup ? null : scopeRef, value: out, effective_from: effective, notes, base_version: latestVersion });
    },
    {
      invalidate: [K.policies],
      success: mode === 'edit' ? 'Scheduled version updated' : 'New policy version saved',
      quietCodes: ['EFFECTIVE_DATE_LOCKED', 'validation_error', 'DUPLICATE_POLICY'],
      onSuccess: onClose,
      onError: (e) => {
        setErr(e);
        setFe(fieldErrorsOf(e));
      },
    },
  );

  const errCode = apiErrorCode(err);
  const pastDate = effective < today();

  return (
    <Modal
      open
      onClose={onClose}
      size="xl"
      title={mode === 'edit' ? `Edit scheduled version — ${def.label}` : mode === 'new_version' ? `New version — ${def.label}` : `New ${def.label} policy`}
      description={mode === 'new_version' && base ? `${base.scope_label} · currently v${base.version}, effective ${formatDate(base.effective_from)}` : undefined}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button loading={save.isPending} onClick={() => save.mutate(undefined)} disabled={!isGroup && !scopeRef}>
            {mode === 'edit' ? 'Save changes' : 'Save version'}
          </Button>
        </>
      }
    >
      <ConflictBanner error={err} invalidate={[K.policies]} onReload={onClose} />
      {errCode && ['EFFECTIVE_DATE_LOCKED', 'DUPLICATE_POLICY', 'validation_error'].includes(errCode) && (
        <Alert tone="red" className="mb-4">
          {apiErrorMessage(err)}
        </Alert>
      )}
      <FormGrid cols={3}>
        <Field label="Scope level" required>
          <Select
            value={scope}
            disabled={mode !== 'override'}
            onChange={(e) => {
              setScope(e.target.value as PolicyScope);
              setScopeRef('');
            }}
            options={def.overridable_at.map((s) => ({ value: s, label: SCOPE_LABELS[s], disabled: s === 'group' && hasGroup && mode === 'override' }))}
          />
        </Field>
        <Field label={isGroup ? 'Applies to' : SCOPE_LABELS[scope]} required={!isGroup} error={fe.scope_ref}>
          {isGroup ? <Input value="All facilities in the group" disabled /> : <Select value={scopeRef} disabled={mode !== 'override'} onChange={(e) => setScopeRef(e.target.value)} placeholder={`Select ${SCOPE_LABELS[scope].toLowerCase()}`} options={refOptions} invalid={!!fe.scope_ref} />}
        </Field>
        <Field label="Effective from" required error={fe.effective_from} hint={lockedThrough ? `Must be after ${formatDate(lockedThrough)} (locked).` : undefined}>
          <Input type="date" min={minDate} value={effective} onChange={(e) => setEffective(e.target.value)} invalid={!!fe.effective_from} />
        </Field>
      </FormGrid>
      <Alert tone={pastDate ? 'amber' : 'blue'} className="my-4">
        {pastDate
          ? 'This date is in the past. The change applies from that date for calculations not yet locked; locked periods are never recalculated.'
          : `Applies forward only: from ${formatDate(effective)} onward. The current version stays in force until then and existing balances/history are unchanged.`}
      </Alert>
      <div className="overflow-hidden rounded-lg border border-slate-200">
        <table className="min-w-full text-sm">
          <thead className="bg-slate-50 text-left text-xs uppercase tracking-wide text-ink-muted">
            <tr>
              {!isGroup && <th className="w-24 px-3 py-2 font-semibold">Override</th>}
              <th className="px-3 py-2 font-semibold">Rule</th>
              <th className="px-3 py-2 font-semibold">Value</th>
              {!isGroup && <th className="px-3 py-2 font-semibold">Group default</th>}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {def.fields.map((f) => {
              const on = isGroup || overridden.has(f.name);
              return (
                <tr key={f.name}>
                  {!isGroup && (
                    <td className="px-3 py-2">
                      <Checkbox
                        aria-label={`Override ${f.label}`}
                        checked={on}
                        onChange={(e) => {
                          const next = new Set(overridden);
                          if (e.target.checked) {
                            next.add(f.name);
                            if (value[f.name] === undefined && groupPolicy?.value[f.name] !== undefined) setValue((v) => ({ ...v, [f.name]: groupPolicy.value[f.name]! }));
                          } else next.delete(f.name);
                          setOverridden(next);
                        }}
                      />
                    </td>
                  )}
                  <td className="px-3 py-2">
                    <p className="text-ink">{f.label}</p>
                    {f.help && <p className="text-xs text-ink-muted">{f.help}</p>}
                  </td>
                  <td className="w-56 px-3 py-2">
                    {on ? <FieldInput f={f} value={value[f.name]} onChange={(v) => setValue((s) => ({ ...s, [f.name]: v }))} error={fe[f.name]} /> : <span className="text-xs italic text-ink-muted">Inherits</span>}
                    {fe[f.name] && <p className="mt-1 text-xs text-red-600">{fe[f.name]}</p>}
                  </td>
                  {!isGroup && <td className="px-3 py-2 text-xs text-ink-muted">{formatPolicyValue(groupPolicy?.value[f.name], f.unit)}</td>}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <Field label="Change note" className="mt-4" hint="Why this change? Shown in the policy register and audit log.">
        <Textarea value={notes ?? ''} onChange={(e) => setNotes(e.target.value)} rows={2} />
      </Field>
    </Modal>
  );
}

/* ------------------------------------------------------------------ */
/* Resolve-for preview                                                 */
/* ------------------------------------------------------------------ */
function ResolveDrawer({ open, onClose, definitions }: { open: boolean; onClose: () => void; definitions: PolicyDefinition[] }) {
  const [key, setKey] = useState('attendance.rules');
  const [mode, setMode] = useState<'employee' | 'context'>('employee');
  const [employee, setEmployee] = useState<string | null>(null);
  const [facility, setFacility] = useState('');
  const [department, setDepartment] = useState('');
  const [grade, setGrade] = useState('');
  const [asOf, setAsOf] = useState(today());
  const facs = useFacilities();
  const deps = useDepartments(facility || undefined);
  const grades = useGrades();
  const params = useMemo(
    () => (mode === 'employee' ? { key, employee_id: employee ?? undefined, as_of: asOf } : { key, facility_id: facility || undefined, department_id: department || undefined, grade_id: grade || undefined, as_of: asOf }),
    [mode, key, employee, facility, department, grade, asOf],
  );
  const ready = open && (mode === 'context' || !!employee);
  const r = useResolvePolicy(params, ready);
  const def = definitions.find((d) => d.key === key);

  return (
    <Drawer open={open} onClose={onClose} width="xl" title="Resolve effective policy">
      <div className="space-y-4">
        <FormGrid>
          <Field label="Policy">
            <Select value={key} onChange={(e) => setKey(e.target.value)} options={definitions.map((d) => ({ value: d.key, label: d.label }))} />
          </Field>
          <Field label="As of date">
            <Input type="date" value={asOf} onChange={(e) => setAsOf(e.target.value)} />
          </Field>
        </FormGrid>
        <Tabs
          value={mode}
          onChange={(k) => setMode(k as 'employee' | 'context')}
          tabs={[
            { key: 'employee', label: 'For an employee' },
            { key: 'context', label: 'For a context' },
          ]}
        />
        {mode === 'employee' ? (
          <Field label="Employee">
            <EmployeePicker value={employee} onChange={(id) => setEmployee(id)} />
          </Field>
        ) : (
          <FormGrid cols={3}>
            <Field label="Facility">
              <Select
                value={facility}
                onChange={(e) => {
                  setFacility(e.target.value);
                  setDepartment('');
                }}
                placeholder="—"
                options={toOptions(facs.data)}
              />
            </Field>
            <Field label="Department">
              <Select value={department} onChange={(e) => setDepartment(e.target.value)} placeholder="—" options={toOptions(deps.data)} />
            </Field>
            <Field label="Grade">
              <Select value={grade} onChange={(e) => setGrade(e.target.value)} placeholder="—" options={(grades.data ?? []).map((g) => ({ value: g.id, label: `${g.code} — ${g.name}` }))} />
            </Field>
          </FormGrid>
        )}

        {!ready ? (
          <EmptyState icon={GitCompareArrows} title="Pick an employee" description="See which value applies and the level it came from." />
        ) : r.isLoading ? (
          <Skeleton className="h-64 w-full" />
        ) : r.error ? (
          <ErrorState message={apiErrorMessage(r.error)} onRetry={() => r.refetch()} />
        ) : r.data ? (
          <>
            {(r.data.context.employee || r.data.context.facility) && (
              <p className="text-sm text-ink-soft">
                {r.data.context.employee && <strong className="text-ink">{r.data.context.employee} · </strong>}
                {[r.data.context.facility, r.data.context.department, r.data.context.grade && `Grade ${r.data.context.grade}`].filter(Boolean).join(' · ')} — as of {formatDate(r.data.as_of)}
              </p>
            )}
            <div className="overflow-hidden rounded-lg border border-slate-200">
              <table className="min-w-full text-sm">
                <thead className="bg-slate-50 text-left text-xs uppercase tracking-wide text-ink-muted">
                  <tr>
                    <th className="px-3 py-2 font-semibold">Rule</th>
                    <th className="px-3 py-2 font-semibold">Effective value</th>
                    <th className="px-3 py-2 font-semibold">Comes from</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {r.data.fields.map((f) => {
                    const fd = def?.fields.find((x) => x.name === f.name);
                    return (
                      <tr key={f.name}>
                        <td className="px-3 py-2 text-ink-soft">{f.label}</td>
                        <td className="px-3 py-2 font-semibold text-ink">{formatPolicyValue(f.value, fd?.unit)}</td>
                        <td className="px-3 py-2">
                          {f.source_scope ? (
                            <div className="flex flex-wrap items-center gap-1.5">
                              <Badge tone={SCOPE_TONE[f.source_scope]}>{f.source_label}</Badge>
                              <span className="text-xs text-ink-muted">
                                v{f.policy_version} · since {formatDate(f.effective_from)}
                              </span>
                            </div>
                          ) : (
                            <span className="text-xs text-amber-700">Not defined</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <Card>
              <CardHeader title="Override chain" subtitle="Applied in this order; later levels replace earlier values." />
              {r.data.chain.length ? (
                <ol className="space-y-2">
                  {r.data.chain.map((c, i) => (
                    <li key={c.policy_id} className="flex items-center gap-2 text-sm">
                      <span className="flex h-5 w-5 items-center justify-center rounded-full bg-slate-100 text-[10px] font-semibold">{i + 1}</span>
                      <Badge tone={SCOPE_TONE[c.scope]}>{c.label}</Badge>
                      <span className="text-xs text-ink-muted">
                        v{c.version} · effective {formatDate(c.effective_from)} · {Object.keys(c.value).length} value(s)
                      </span>
                    </li>
                  ))}
                </ol>
              ) : (
                <EmptyState icon={History} title="No policy in force for this date" />
              )}
            </Card>
          </>
        ) : null}
      </div>
    </Drawer>
  );
}
