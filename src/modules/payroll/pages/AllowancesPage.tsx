import { useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Calculator, CheckCircle2, GitBranch, Lock, Pencil, Play, Plus } from 'lucide-react';
import { Alert, Badge, Button, Card, CardHeader, Checkbox, ConfirmDialog, DataTable, DescriptionList, Drawer, EmptyState, Field, FilterBar, FormGrid, Input, Modal, PageHeader, SearchInput, Select, Tabs, Textarea, type Column } from '@/components/ui';
import { usePermissions } from '@/auth/store';
import { employeeOptions, useEmployeeOptions, useGrades } from '@/api/lookups';
import { apiErrorMessage } from '@/lib/http';
import { formatDate, formatDateTime } from '@/lib/utils';
import { previewAllowance, useActivateRule, useAllowanceCalcs, useAllowancePeriodAction, useAllowancePeriods, useAllowanceRules, useApproveCalc, useRunAllowances, useSaveRule } from '../api';
import { cmpMoney } from '../money';
import { EmployeeCell, Money, MoneyInput, PayStatus, PlaceholderNote, QueryState, fieldErrors, handleFormError, moneyStr, periodLabel } from '../components/common';
import type { AllowanceCalculation, AllowancePreview, AllowanceRule } from '../types';

const UNIT_INPUTS = [
  { value: 'NIGHT_SHIFTS', label: 'Night shifts (roster)' },
  { value: 'EVENING_SHIFTS', label: 'Evening shifts (roster)' },
  { value: 'ONCALL_COUNT', label: 'On-call duties' },
  { value: 'OT_HOURS', label: 'Overtime hours' },
  { value: 'TRAVEL_DAYS', label: 'Travel days (approved trips)' },
];
const DEPT_TYPES = ['ICU', 'emergency', 'OT', 'ward', 'radiology', 'lab', 'pharmacy', 'opd', 'admin', 'support'];
const TYPES = [
  { value: 'night_shift', label: 'Night shift' },
  { value: 'on_call', label: 'On-call' },
  { value: 'risk_duty', label: 'Duty / risk' },
  { value: 'travel_per_diem', label: 'Travel per diem' },
  { value: 'uniform', label: 'Uniform / washing' },
  { value: 'other', label: 'Other' },
];

export default function AllowancesPage() {
  const [sp, setSp] = useSearchParams();
  const { can } = usePermissions();
  // The preview needs the staff directory, which an approver-only role cannot open.
  const canPreview = can('allowance.configure');
  const wanted = sp.get('tab') ?? 'rules';
  const tab = wanted === 'preview' && !canPreview ? 'rules' : wanted;
  return (
    <div>
      <PageHeader title="Allowances" subtitle="Effective-dated, versioned rules → reproducible calculations (inputs snapshot + rule version) → maker-checker approve and lock per period." />
      <Alert tone="amber" className="mb-5" title="Policy-dependent values">
        Allowance types, rates, caps and eligibility are placeholders until HR/Finance give written approval. Locked periods change only via reversal in an open period.
      </Alert>
      <Tabs
        className="mb-5"
        value={tab}
        onChange={(t) => setSp({ tab: t }, { replace: true })}
        tabs={[
          { key: 'rules', label: 'Rules' },
          { key: 'calculations', label: 'Period calculations' },
          ...(canPreview ? [{ key: 'preview', label: 'Calculation preview' }] : []),
        ]}
      />
      {tab === 'rules' && <RulesTab />}
      {tab === 'calculations' && <CalculationsTab />}
      {tab === 'preview' && <PreviewTab />}
    </div>
  );
}

/* ---------------- Rules ---------------- */

function RulesTab() {
  const rules = useAllowanceRules();
  const grades = useGrades();
  const { can } = usePermissions();
  const activate = useActivateRule();
  const [drawer, setDrawer] = useState<{ mode: 'create' | 'version' | 'edit'; rule?: AllowanceRule } | null>(null);
  const [activating, setActivating] = useState<AllowanceRule | null>(null);
  const groups = useMemo(() => {
    const m = new Map<string, AllowanceRule[]>();
    (rules.data ?? []).forEach((r) => m.set(r.rule_code, [...(m.get(r.rule_code) ?? []), r]));
    return Array.from(m.entries());
  }, [rules.data]);
  const manage = can('allowance.configure');
  return (
    <QueryState isLoading={rules.isLoading} error={rules.error} onRetry={rules.refetch}>
      <div className="mb-4 flex justify-end">
        {manage && (
          <Button icon={<Plus className="h-4 w-4" />} onClick={() => setDrawer({ mode: 'create' })}>
            New rule
          </Button>
        )}
      </div>
      {groups.length === 0 ? (
        <Card>
          <EmptyState title="No allowance rules" />
        </Card>
      ) : (
        <div className="space-y-4">
          {groups.map(([code, versions]) => {
            const current = versions.find((v) => v.status === 'active') ?? versions[0]!;
            const draft = versions.find((v) => v.status === 'draft');
            return (
              <Card key={code}>
                <CardHeader
                  title={
                    <span className="flex flex-wrap items-center gap-2">
                      {current.name} <span className="font-mono text-xs text-ink-muted">{code}</span>
                      {current.placeholder && <PlaceholderNote />}
                    </span>
                  }
                  subtitle={TYPES.find((t) => t.value === current.allowance_type)?.label ?? current.allowance_type}
                  actions={
                    manage ? (
                      draft ? (
                        <>
                          <Button size="sm" variant="ghost" icon={<Pencil className="h-3.5 w-3.5" />} onClick={() => setDrawer({ mode: 'edit', rule: draft })}>
                            Edit draft v{draft.version}
                          </Button>
                          <Button size="sm" onClick={() => setActivating(draft)}>
                            Activate v{draft.version}
                          </Button>
                        </>
                      ) : (
                        <Button size="sm" variant="outline" icon={<GitBranch className="h-3.5 w-3.5" />} onClick={() => setDrawer({ mode: 'version', rule: current })}>
                          New version
                        </Button>
                      )
                    ) : undefined
                  }
                />
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead className="text-left text-xs uppercase text-ink-muted">
                      <tr>
                        <th className="py-1 pr-3">Version</th>
                        <th className="py-1 pr-3">Calculation</th>
                        <th className="py-1 pr-3">Cap</th>
                        <th className="py-1 pr-3">Eligibility</th>
                        <th className="py-1 pr-3">Effective</th>
                        <th className="py-1">Status</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {versions.map((v) => (
                        <tr key={v.id}>
                          <td className="py-2 pr-3">v{v.version}</td>
                          <td className="py-2 pr-3">{v.calculation_method === 'fixed' ? `₹${v.rate} / month` : v.calculation_method === 'per_unit' ? `₹${v.rate} × ${v.unit_input}` : `${v.rate}% of Basic`}</td>
                          <td className="py-2 pr-3">{v.cap ? <Money value={v.cap} /> : '—'}</td>
                          <td className="py-2 pr-3">
                            <div className="flex flex-wrap gap-1">
                              {v.eligibility.grade_ids.map((g) => (
                                <Badge key={g} tone="blue">
                                  {grades.data?.find((x) => x.id === g)?.code ?? g}
                                </Badge>
                              ))}
                              {v.eligibility.department_types.map((d) => (
                                <Badge key={d} tone="teal">
                                  {d}
                                </Badge>
                              ))}
                              {!v.eligibility.grade_ids.length && !v.eligibility.department_types.length && <span className="text-xs text-ink-muted">All staff</span>}
                            </div>
                          </td>
                          <td className="py-2 pr-3 text-xs">
                            {formatDate(v.effective_from)} → {v.effective_to ? formatDate(v.effective_to) : 'open'}
                          </td>
                          <td className="py-2">
                            <PayStatus status={v.status} />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </Card>
            );
          })}
        </div>
      )}
      {drawer && <RuleDrawer mode={drawer.mode} rule={drawer.rule} onClose={() => setDrawer(null)} />}
      <ConfirmDialog
        open={!!activating}
        onClose={() => setActivating(null)}
        title={`Activate ${activating?.rule_code} v${activating?.version}?`}
        message={`From ${formatDate(activating?.effective_from)} this version replaces the current one. Effective dates inside a locked period are rejected.`}
        confirmLabel="Activate"
        loading={activate.isPending}
        onConfirm={() => activating && activate.mutate(activating.id, { onSuccess: () => setActivating(null) })}
      />
    </QueryState>
  );
}

function RuleDrawer({ mode, rule, onClose }: { mode: 'create' | 'version' | 'edit'; rule?: AllowanceRule; onClose: () => void }) {
  const grades = useGrades();
  const save = useSaveRule();
  const next = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth() + 1, 1)).toISOString().slice(0, 10);
  const [d, setD] = useState<Partial<AllowanceRule>>(
    rule
      ? { ...rule, effective_from: mode === 'version' ? next : rule.effective_from }
      : { rule_code: 'ALW-', name: '', allowance_type: 'night_shift', calculation_method: 'per_unit', unit_input: 'NIGHT_SHIFTS', rate: '', cap: null, frequency: 'monthly', effective_from: next, placeholder: true, eligibility: { grade_ids: [], department_types: [], facility_ids: [], employment_types: [] } },
  );
  const [errors, setErrors] = useState<Record<string, string>>({});
  const el = d.eligibility ?? { grade_ids: [], department_types: [], facility_ids: [], employment_types: [] };
  const toggle = (k: 'grade_ids' | 'department_types', v: string) => setD({ ...d, eligibility: { ...el, [k]: el[k].includes(v) ? el[k].filter((x) => x !== v) : [...el[k], v] } });
  return (
    <Drawer
      open
      onClose={onClose}
      width="lg"
      title={mode === 'create' ? 'New allowance rule' : mode === 'version' ? `New version of ${rule?.rule_code}` : `Edit draft ${rule?.rule_code} v${rule?.version}`}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            loading={save.isPending}
            onClick={() => {
              const missing: Record<string, string> = {};
              if (mode === 'create' && !/^[A-Z0-9][A-Z0-9_-]*[A-Z0-9]$/.test(d.rule_code ?? '')) missing.rule_code = 'Enter a full code, for example ALW-NIGHT';
              if (!d.name?.trim()) missing.name = 'Required';
              setErrors(missing);
              if (Object.keys(missing).length) return;
              save.mutate(
                { mode, id: rule?.id, body: { ...d, cap: d.cap || null } },
                {
                  onSuccess: onClose,
                  onError: (e) => {
                    handleFormError(e);
                    setErrors(fieldErrors(e));
                  },
                },
              );
            }}
          >
            Save as draft
          </Button>
        </>
      }
    >
      <div className="space-y-5">
        <Alert tone="blue">Saved as a draft version. Activate it to apply from its effective date; earlier versions remain for reproducing past calculations.</Alert>
        <FormGrid>
          <Field label="Rule code" required error={errors.rule_code}>
            <Input value={d.rule_code ?? ''} disabled={mode !== 'create'} onChange={(e) => setD({ ...d, rule_code: e.target.value.toUpperCase() })} />
          </Field>
          <Field label="Name" required error={errors.name}>
            <Input value={d.name ?? ''} onChange={(e) => setD({ ...d, name: e.target.value })} />
          </Field>
          <Field label="Allowance type" required error={errors.allowance_type}>
            <Select value={d.allowance_type} disabled={mode !== 'create'} onChange={(e) => setD({ ...d, allowance_type: e.target.value })} options={TYPES} />
          </Field>
          <Field label="Method" required error={errors.calculation_method}>
            <Select value={d.calculation_method} onChange={(e) => setD({ ...d, calculation_method: e.target.value as AllowanceRule['calculation_method'] })} options={[{ value: 'per_unit', label: 'Rate × units' }, { value: 'fixed', label: 'Fixed per month' }, { value: 'percent_of_basic', label: '% of Basic' }]} />
          </Field>
          {d.calculation_method === 'per_unit' && (
            <Field label="Unit input" required error={errors.unit_input}>
              <Select value={d.unit_input ?? ''} placeholder="Choose" onChange={(e) => setD({ ...d, unit_input: e.target.value })} options={UNIT_INPUTS} />
            </Field>
          )}
          <Field label={d.calculation_method === 'percent_of_basic' ? 'Percentage' : 'Rate / amount'} required error={errors.rate}>
            {d.calculation_method === 'percent_of_basic' ? <Input value={String(d.rate ?? '')} onChange={(e) => setD({ ...d, rate: e.target.value })} placeholder="%" /> : <MoneyInput value={String(d.rate ?? '')} onChange={(e) => setD({ ...d, rate: e.target.value })} />}
          </Field>
          <Field label="Cap (optional)" error={errors.cap}>
            <MoneyInput value={d.cap ?? ''} onChange={(e) => setD({ ...d, cap: e.target.value })} />
          </Field>
          <Field label="Frequency">
            <Select value={d.frequency} onChange={(e) => setD({ ...d, frequency: e.target.value as AllowanceRule['frequency'] })} options={[{ value: 'monthly', label: 'Monthly' }, { value: 'per_event', label: 'Per event' }]} />
          </Field>
          <Field label="Effective from" required error={errors.effective_from}>
            <Input type="date" value={d.effective_from ?? ''} onChange={(e) => setD({ ...d, effective_from: e.target.value })} />
          </Field>
        </FormGrid>
        <Field label="Eligible grades (none = all)">
          <div className="flex flex-wrap gap-3">
            {(grades.data ?? []).map((g) => (
              <Checkbox key={g.id} label={g.code} checked={el.grade_ids.includes(g.id)} onChange={() => toggle('grade_ids', g.id)} />
            ))}
          </div>
        </Field>
        <Field label="Eligible department types (none = all)">
          <div className="flex flex-wrap gap-3">
            {DEPT_TYPES.map((t) => (
              <Checkbox key={t} label={t} checked={el.department_types.includes(t)} onChange={() => toggle('department_types', t)} />
            ))}
          </div>
        </Field>
        <Checkbox label="Rate is a placeholder pending HR/Finance confirmation" checked={!!d.placeholder} onChange={(e) => setD({ ...d, placeholder: e.target.checked })} />
      </div>
    </Drawer>
  );
}

/* ---------------- Calculations ---------------- */

function CalculationsTab() {
  const periods = useAllowancePeriods();
  const { can, user } = usePermissions();
  const [period, setPeriod] = useState('');
  const sel = period || periods.data?.[0]?.period || '';
  const [q, setQ] = useState('');
  const calcs = useAllowanceCalcs(sel, { q: q || undefined });
  const runCalc = useRunAllowances();
  const periodAct = useAllowancePeriodAction();
  const [confirm, setConfirm] = useState<null | 'run' | 'approve' | 'lock'>(null);
  const [adjust, setAdjust] = useState<AllowanceCalculation | null>(null);
  const p = calcs.data?.period;
  const isMaker = p?.run_by_id === user?.employee_id;
  const cols: Column<AllowanceCalculation>[] = [
    { key: 'emp', header: 'Employee', cell: (c) => <EmployeeCell employee={c.employee} /> },
    { key: 'rule', header: 'Rule', cell: (c) => <div><p>{c.rule_name}</p><p className="font-mono text-xs text-ink-muted">{c.rule_code} v{c.rule_version}</p></div> },
    { key: 'inputs', header: 'Inputs snapshot', cell: (c) => <p className="max-w-xs text-xs text-ink-muted">{Object.entries(c.input_snapshot).filter(([k]) => !['period', 'facility'].includes(k)).map(([k, v]) => `${k}: ${v}`).join(' · ')}</p> },
    { key: 'why', header: 'Explanation', cell: (c) => <span className="text-xs">{c.explanation}</span> },
    { key: 'calc', header: 'Calculated', align: 'right', cell: (c) => <Money value={c.calculated_amount} /> },
    { key: 'appr', header: 'Approved', align: 'right', cell: (c) => <Money value={c.approved_amount} /> },
    { key: 'st', header: 'Status', cell: (c) => <PayStatus status={c.status} /> },
    {
      key: 'act',
      header: '',
      cell: (c) =>
        c.status === 'calculated' && can(['allowance.manage', 'payroll.approve']) && !isMaker ? (
          <Button size="sm" variant="ghost" onClick={(e) => { e.stopPropagation(); setAdjust(c); }}>
            Review
          </Button>
        ) : null,
    },
  ];
  return (
    <div className="space-y-4">
      <Card>
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div className="flex flex-wrap items-end gap-4">
            <Field label="Period">
              <Select value={sel} onChange={(e) => setPeriod(e.target.value)} options={(periods.data ?? []).map((x) => ({ value: x.period, label: `${periodLabel(x.period)} · ${x.status}` }))} className="w-56" />
            </Field>
            {p && (
              <div className="space-y-1 text-sm">
                <div className="flex items-center gap-2">
                  <PayStatus status={p.status} /> <span className="text-ink-muted">{p.count} lines ·</span> <Money value={p.total} strong />
                </div>
                <p className="text-xs text-ink-muted">
                  {p.run_by_name && `Run by ${p.run_by_name} ${formatDateTime(p.run_at)}`}
                  {p.approved_by_name && ` · approved by ${p.approved_by_name}`}
                  {p.locked_by_name && ` · locked by ${p.locked_by_name}`}
                </p>
              </div>
            )}
          </div>
          <div className="flex flex-wrap gap-2">
            {can('allowance.manage') && p && ['open', 'calculated'].includes(p.status) && (
              <Button variant="outline" icon={<Play className="h-4 w-4" />} onClick={() => setConfirm('run')}>
                {p.status === 'open' ? 'Run calculation' : 'Re-run'}
              </Button>
            )}
            {p?.status === 'calculated' && can(['allowance.manage', 'payroll.approve']) && (
              <span title={isMaker ? 'Maker-checker: you ran this calculation.' : undefined}>
                <Button variant="success" icon={<CheckCircle2 className="h-4 w-4" />} disabled={isMaker} onClick={() => setConfirm('approve')}>
                  Approve period
                </Button>
              </span>
            )}
            {p?.status === 'approved' && can(['allowance.manage', 'payroll.lock']) && (
              <span title={isMaker ? 'Maker-checker: you ran this calculation.' : undefined}>
                <Button icon={<Lock className="h-4 w-4" />} disabled={isMaker} onClick={() => setConfirm('lock')}>
                  Lock period
                </Button>
              </span>
            )}
          </div>
        </div>
      </Card>
      <FilterBar>
        <SearchInput value={q} onChange={setQ} placeholder="Search employee" className="w-64" />
      </FilterBar>
      <DataTable dense columns={cols} rows={calcs.data?.items} rowKey={(c) => c.id} loading={calcs.isLoading || periods.isLoading} error={calcs.error ? apiErrorMessage(calcs.error) : null} onRetry={calcs.refetch} empty={<EmptyState icon={Calculator} title="No calculations for this period" description="Run the calculation to apply active rules to approved inputs." />} />
      <ConfirmDialog open={confirm === 'run'} onClose={() => setConfirm(null)} title={`Run calculation for ${periodLabel(sel)}?`} message="Applies the rule versions effective at period end to the current input snapshot. Existing unapproved lines are replaced." confirmLabel="Run" loading={runCalc.isPending} onConfirm={() => runCalc.mutate(sel, { onSuccess: () => setConfirm(null) })} />
      <ConfirmDialog open={confirm === 'approve'} onClose={() => setConfirm(null)} tone="success" title={`Approve ${periodLabel(sel)} allowances?`} message={p && <span>{p.count} lines totalling <Money value={p.total} strong />, run by {p.run_by_name}. Unreviewed lines are approved at the calculated amount.</span>} confirmLabel="Approve" loading={periodAct.isPending} onConfirm={() => periodAct.mutate({ period: sel, action: 'approve' }, { onSuccess: () => setConfirm(null) })} />
      <ConfirmDialog open={confirm === 'lock'} onClose={() => setConfirm(null)} title={`Lock ${periodLabel(sel)}?`} message={`Approved by ${p?.approved_by_name}. Locked results feed payroll and cannot be modified — corrections need a reversal in an open period.`} confirmLabel="Lock" loading={periodAct.isPending} onConfirm={() => periodAct.mutate({ period: sel, action: 'lock' }, { onSuccess: () => setConfirm(null) })} />
      {adjust && <AdjustModal calc={adjust} onClose={() => setAdjust(null)} />}
    </div>
  );
}

function AdjustModal({ calc, onClose }: { calc: AllowanceCalculation; onClose: () => void }) {
  const approve = useApproveCalc();
  const [amount, setAmount] = useState(calc.calculated_amount);
  const [note, setNote] = useState('');
  const valid = moneyStr.safeParse(amount).success;
  const differs = valid && cmpMoney(amount, calc.calculated_amount) !== 0;
  return (
    <Modal
      open
      onClose={onClose}
      size="sm"
      title={`Review ${calc.rule_code} — ${calc.employee.name}`}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="success" disabled={!valid || (differs && note.trim().length < 3)} loading={approve.isPending} onClick={() => approve.mutate({ id: calc.id, approved_amount: amount, note: note.trim() || undefined }, { onSuccess: onClose })}>
            Approve line
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <p className="text-sm text-ink-soft">{calc.explanation}</p>
        <Field label="Approved amount" required>
          <MoneyInput value={amount} onChange={(e) => setAmount(e.target.value)} />
        </Field>
        <Field label="Reason for adjustment" required={differs}>
          <Textarea value={note} onChange={(e) => setNote(e.target.value)} />
        </Field>
      </div>
    </Modal>
  );
}

/* ---------------- Preview ---------------- */

function PreviewTab() {
  const rules = useAllowanceRules();
  const [search, setSearch] = useState('');
  const emps = useEmployeeOptions({ q: search || undefined });
  const [empId, setEmpId] = useState('');
  const [ruleId, setRuleId] = useState('');
  const [period, setPeriod] = useState(new Date().toISOString().slice(0, 7));
  const [units, setUnits] = useState('');
  const [res, setRes] = useState<AllowancePreview | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const run = async () => {
    setLoading(true);
    setErr(null);
    try {
      setRes(await previewAllowance({ employee_id: empId, rule_id: ruleId, period, units: units || undefined }));
    } catch (e) {
      setErr(apiErrorMessage(e));
    } finally {
      setLoading(false);
    }
  };
  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <Card>
        <CardHeader title="Preview a calculation" subtitle="Repeatable: same inputs + rule version → same result" />
        <div className="space-y-4">
          <FormGrid>
            <Field label="Find employee">
              <SearchInput value={search} onChange={setSearch} placeholder="Name or code" />
            </Field>
            <Field label="Employee" required>
              <Select placeholder="Select" value={empId} onChange={(e) => setEmpId(e.target.value)} options={employeeOptions(emps.data)} />
            </Field>
            <Field label="Rule version" required>
              <Select placeholder="Select" value={ruleId} onChange={(e) => setRuleId(e.target.value)} options={(rules.data ?? []).map((r) => ({ value: r.id, label: `${r.rule_code} v${r.version} (${r.status})` }))} />
            </Field>
            <Field label="Period" required>
              <Input type="month" value={period} onChange={(e) => setPeriod(e.target.value)} />
            </Field>
            <Field label="Override units (optional)" hint="Leave blank to use the captured roster/attendance input">
              <Input type="number" min={0} value={units} onChange={(e) => setUnits(e.target.value)} />
            </Field>
          </FormGrid>
          <Button icon={<Calculator className="h-4 w-4" />} disabled={!empId || !ruleId || !period} loading={loading} onClick={run}>
            Calculate preview
          </Button>
        </div>
      </Card>
      <Card>
        <CardHeader title="Result" />
        {err ? (
          <Alert tone="red">{err}</Alert>
        ) : res ? (
          <div className="space-y-4">
            <EmployeeCell employee={res.employee} />
            {!res.eligible && <Alert tone="amber">Not eligible under this rule version.</Alert>}
            <div className="flex items-center justify-between rounded-lg bg-brand-50 px-4 py-3">
              <span className="text-sm font-medium text-brand-800">
                {res.rule_code} v{res.rule_version}
              </span>
              <Money value={res.calculated_amount} className="text-lg font-semibold text-brand-800" />
            </div>
            <p className="text-sm text-ink-soft">{res.explanation}</p>
            <DescriptionList cols={2} items={Object.entries(res.input_snapshot).map(([k, v]) => ({ label: k.replace(/_/g, ' '), value: v }))} />
          </div>
        ) : (
          <EmptyState title="Choose an employee and rule version" />
        )}
      </Card>
    </div>
  );
}
