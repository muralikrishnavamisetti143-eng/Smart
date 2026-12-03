import { useEffect, useState } from 'react';
import { Pencil, Plus, Trash2 } from 'lucide-react';
import { Alert, Badge, Button, ConfirmDialog, DataTable, EmptyState, Field, FilterBar, FormGrid, Input, Modal, Select, type Column } from '@/components/ui';
import { usePermissions } from '@/auth/store';
import { toOptions, useDepartments, useDesignations } from '@/api/lookups';
import { apiErrorMessage } from '@/lib/http';
import { ruleErrorInfo, useCoverageRules, useDeleteCoverageRule, useSaveCoverageRule, useShifts } from '../api';
import type { CoverageRule, CoverageRuleInput, DayType, SkillRequirement } from '../types';
import { ShiftChip } from './ShiftBits';

const DAY_TYPES: { value: DayType; label: string }[] = [
  { value: 'all', label: 'Every day' },
  { value: 'weekday', label: 'Weekdays' },
  { value: 'weekend', label: 'Weekends' },
  { value: 'holiday', label: 'Public holidays' },
];
const CADRES = ['doctor', 'nurse', 'technician', 'support', 'admin'];

type Row = CoverageRule & { department_name?: string };

export function CoverageRulesTab() {
  const { can } = usePermissions();
  const manage = can('roster.rules.manage');
  const [dep, setDep] = useState('');
  const q = useCoverageRules(dep || undefined);
  const shifts = useShifts();
  const deps = useDepartments();
  const desig = useDesignations();
  const del = useDeleteCoverageRule();
  const [editing, setEditing] = useState<Row | 'new' | null>(null);
  const [deleting, setDeleting] = useState<Row | null>(null);
  const shiftBy = (c: string) => shifts.data?.find((s) => s.code === c);
  const skillText = (s: SkillRequirement) => (s.cadre ? s.cadre : (s.designation_ids ?? []).map((id) => desig.data?.find((d) => d.id === id)?.name ?? id).join(' / '));

  const cols: Column<Row>[] = [
    { key: 'dep', header: 'Department', cell: (r) => <span className="font-medium text-ink">{r.department_name}</span> },
    { key: 'shift', header: 'Shift', cell: (r) => <ShiftChip shift={shiftBy(r.shift_code)} code={r.shift_code} compact /> },
    { key: 'day', header: 'Applies', cell: (r) => DAY_TYPES.find((d) => d.value === r.day_type)?.label },
    { key: 'min', header: 'Min headcount', align: 'right', cell: (r) => <span className="font-semibold text-ink">{r.min_headcount}</span> },
    {
      key: 'skill',
      header: 'Required skill mix',
      cell: (r) =>
        r.skill_mix.length ? (
          <div className="flex flex-wrap gap-1">
            {r.skill_mix.map((s, i) => (
              <Badge key={i} tone="blue">
                <span title={skillText(s)}>
                  {s.count} × {s.label}
                </span>
              </Badge>
            ))}
          </div>
        ) : (
          <span className="text-ink-muted">Any</span>
        ),
    },
    { key: 'ratio', header: 'Nurse : bed', cell: (r) => (r.nurse_bed_ratio ? `${r.nurse_bed_ratio} · ${r.beds} beds` : '—') },
    {
      key: 'act',
      header: '',
      align: 'right',
      cell: (r) =>
        manage && (
          <div className="flex justify-end gap-1">
            <Button size="icon" variant="ghost" aria-label="Edit rule" onClick={() => setEditing(r)}>
              <Pencil className="h-4 w-4" />
            </Button>
            <Button size="icon" variant="ghost" aria-label="Delete rule" onClick={() => setDeleting(r)}>
              <Trash2 className="h-4 w-4 text-red-600" />
            </Button>
          </div>
        ),
    },
  ];

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-ink-muted">Minimum headcount and skill mix per shift per department. Coverage is only asserted where a rule exists.</p>
        {manage && (
          <Button icon={<Plus className="h-4 w-4" />} onClick={() => setEditing('new')}>
            New rule
          </Button>
        )}
      </div>
      <FilterBar>
        <Select aria-label="Department" value={dep} onChange={(e) => setDep(e.target.value)} options={toOptions((deps.data ?? []).filter((d) => d.clinical))} placeholder="All departments" />
      </FilterBar>
      <DataTable
        columns={cols}
        rows={q.data}
        rowKey={(r) => r.id}
        loading={q.isLoading}
        error={q.isError ? apiErrorMessage(q.error) : null}
        onRetry={() => q.refetch()}
        empty={<EmptyState title="No coverage rules" description="Without a rule, shifts are shown without a covered / uncovered state." action={manage ? <Button onClick={() => setEditing('new')}>New rule</Button> : undefined} />}
      />
      <RuleModal rule={editing} onClose={() => setEditing(null)} />
      <ConfirmDialog
        open={!!deleting}
        onClose={() => setDeleting(null)}
        tone="danger"
        loading={del.isPending}
        title="Delete coverage rule?"
        message={`${deleting?.department_name} · ${deleting?.shift_code} will no longer be checked for coverage.`}
        confirmLabel="Delete"
        onConfirm={() => deleting && del.mutate(deleting.id, { onSuccess: () => setDeleting(null) })}
      />
    </div>
  );
}

function RuleModal({ rule, onClose }: { rule: Row | 'new' | null; onClose: () => void }) {
  const editing = rule && rule !== 'new' ? rule : undefined;
  const deps = useDepartments();
  const shifts = useShifts('active');
  const desig = useDesignations();
  const save = useSaveCoverageRule();
  const blank: CoverageRuleInput = { department_id: '', shift_code: '', day_type: 'all', min_headcount: 1, skill_mix: [], nurse_bed_ratio: '', beds: null, effective_from: new Date().toISOString().slice(0, 10) };
  const [v, setV] = useState<CoverageRuleInput>(blank);
  const [fe, setFe] = useState<Record<string, string>>({});
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    if (rule) {
      setV(editing ? { department_id: editing.department_id, shift_code: editing.shift_code, day_type: editing.day_type, min_headcount: editing.min_headcount, skill_mix: editing.skill_mix.map((s) => ({ ...s })), nurse_bed_ratio: editing.nurse_bed_ratio ?? '', beds: editing.beds ?? null, effective_from: editing.effective_from } : blank);
      setFe({});
      setErr(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rule]);
  const set = <K extends keyof CoverageRuleInput>(k: K, val: CoverageRuleInput[K]) => setV((p) => ({ ...p, [k]: val }));
  const roleOptions = [...CADRES.map((c) => ({ value: `cadre:${c}`, label: `Any ${c}` })), ...(desig.data ?? []).filter((d) => d.clinical).map((d) => ({ value: `des:${d.id}`, label: d.name }))];
  const roleValue = (s: SkillRequirement) => (s.cadre ? `cadre:${s.cadre}` : s.designation_ids?.[0] ? `des:${s.designation_ids[0]}` : '');
  const setSkill = (i: number, patch: Partial<SkillRequirement>) => set('skill_mix', v.skill_mix.map((s, idx) => (idx === i ? { ...s, ...patch } : s)));

  const submit = () => {
    setErr(null);
    setFe({});
    const local: Record<string, string> = {};
    if (!v.department_id) local.department_id = 'Required';
    if (!v.shift_code) local.shift_code = 'Required';
    if (v.skill_mix.reduce((a, s) => a + Number(s.count || 0), 0) > v.min_headcount) local.skill_mix = 'Skill mix needs more people than the minimum headcount';
    if (v.nurse_bed_ratio && !/^\d+:\d+$/.test(v.nurse_bed_ratio)) local.nurse_bed_ratio = 'Use the form 1:2';
    if (Object.keys(local).length) return setFe(local);
    save.mutate(
      { id: editing?.id, data: { ...v, nurse_bed_ratio: v.nurse_bed_ratio || null } },
      {
        onSuccess: onClose,
        onError: (e) => {
          setFe(ruleErrorInfo(e).fieldErrors ?? {});
          setErr(apiErrorMessage(e));
        },
      },
    );
  };

  return (
    <Modal
      open={!!rule}
      onClose={onClose}
      size="lg"
      title={editing ? 'Edit coverage rule' : 'New coverage rule'}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={submit} loading={save.isPending}>
            Save rule
          </Button>
        </>
      }
    >
      {err && (
        <Alert tone="red" className="mb-3">
          {err}
        </Alert>
      )}
      <FormGrid>
        <Field label="Department" required error={fe.department_id}>
          <Select value={v.department_id} onChange={(e) => set('department_id', e.target.value)} options={toOptions((deps.data ?? []).filter((d) => d.clinical))} placeholder="Select" />
        </Field>
        <Field label="Shift" required error={fe.shift_code}>
          <Select value={v.shift_code} onChange={(e) => set('shift_code', e.target.value)} options={(shifts.data ?? []).map((s) => ({ value: s.code, label: `${s.code} · ${s.name}` }))} placeholder="Select" />
        </Field>
        <Field label="Applies on" error={fe.day_type}>
          <Select value={v.day_type} onChange={(e) => set('day_type', e.target.value as DayType)} options={DAY_TYPES} />
        </Field>
        <Field label="Minimum headcount" required error={fe.min_headcount}>
          <Input type="number" min={0} value={v.min_headcount} onChange={(e) => set('min_headcount', Number(e.target.value))} />
        </Field>
        <Field label="Nurse : bed ratio" hint="e.g. 1:2 — warns when nurses rostered fall short" error={fe.nurse_bed_ratio}>
          <Input value={v.nurse_bed_ratio ?? ''} onChange={(e) => set('nurse_bed_ratio', e.target.value)} placeholder="1:2" />
        </Field>
        <Field label="Beds" error={fe.beds}>
          <Input type="number" min={0} value={v.beds ?? ''} onChange={(e) => set('beds', e.target.value ? Number(e.target.value) : null)} />
        </Field>
        <Field label="Effective from" required>
          <Input type="date" value={v.effective_from} onChange={(e) => set('effective_from', e.target.value)} />
        </Field>
      </FormGrid>
      <div className="mt-5">
        <div className="mb-2 flex items-center justify-between">
          <p className="text-sm font-semibold text-ink">Required skill mix</p>
          <Button size="sm" variant="ghost" icon={<Plus className="h-3.5 w-3.5" />} onClick={() => set('skill_mix', [...v.skill_mix, { label: 'Staff nurse', cadre: 'nurse', count: 1 }])}>
            Add role
          </Button>
        </div>
        {fe.skill_mix && <p className="mb-2 text-xs text-red-600">{fe.skill_mix}</p>}
        <div className="space-y-2">
          {v.skill_mix.map((s, i) => (
            <div key={i} className="flex flex-wrap items-center gap-2">
              <Input className="w-24" type="number" min={1} aria-label="Count" value={s.count} onChange={(e) => setSkill(i, { count: Number(e.target.value) })} />
              <span className="text-sm text-ink-muted">×</span>
              <Input className="w-44" aria-label="Label" value={s.label} onChange={(e) => setSkill(i, { label: e.target.value })} placeholder="e.g. Senior nurse" />
              <Select
                className="w-56"
                aria-label="Matches"
                value={roleValue(s)}
                options={roleOptions}
                onChange={(e) => {
                  const [kind, val] = e.target.value.split(':');
                  setSkill(i, kind === 'cadre' ? { cadre: val, designation_ids: [] } : { cadre: undefined, designation_ids: val ? [val] : [] });
                }}
              />
              <Button size="icon" variant="ghost" aria-label="Remove role" onClick={() => set('skill_mix', v.skill_mix.filter((_, idx) => idx !== i))}>
                <Trash2 className="h-4 w-4" />
              </Button>
            </div>
          ))}
          {!v.skill_mix.length && <p className="text-xs text-ink-muted">No specific roles required — any staff count toward the minimum.</p>}
        </div>
      </div>
    </Modal>
  );
}
