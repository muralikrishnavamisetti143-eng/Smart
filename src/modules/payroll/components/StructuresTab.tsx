import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Pencil, Plus } from 'lucide-react';
import { Alert, Badge, Button, Card, CardHeader, Checkbox, DataTable, Drawer, EmptyState, Field, FilterBar, FormGrid, Input, SearchInput, Select, type Column } from '@/components/ui';
import { usePermissions } from '@/auth/store';
import { useFacilities, useGrades, toOptions } from '@/api/lookups';
import { apiErrorMessage } from '@/lib/http';
import { formatDate } from '@/lib/utils';
import { useComponents, useEmployeeSalaries, useSaveStructure, useStructures } from '../api';
import { EmployeeCell, Money, PayStatus, QueryState, fieldErrors, handleFormError } from './common';
import type { EmployeeSalaryRow, SalaryStructure } from '../types';

const PROFILE: Record<string, string> = { employee: 'Employee (PF/ESI/PT/TDS)', professional: 'Professional fee (TDS only)', stipend: 'Stipend (no statutory)' };

export function StructuresTab() {
  const s = useStructures();
  const comps = useComponents();
  const grades = useGrades();
  const fac = useFacilities();
  const { can } = usePermissions();
  const [editing, setEditing] = useState<SalaryStructure | 'new' | null>(null);
  const compBy = (code: string) => comps.data?.find((c) => c.code === code);
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-ink-muted">Structures bundle ordered components by grade and/or facility. BASIC is mandatory for employee-profile structures.</p>
        {can('payroll.structure.manage') && (
          <Button icon={<Plus className="h-4 w-4" />} onClick={() => setEditing('new')}>
            New structure
          </Button>
        )}
      </div>
      <QueryState isLoading={s.isLoading} error={s.error} onRetry={s.refetch}>
        {s.data?.length === 0 ? (
          <Card>
            <EmptyState title="No structures yet" />
          </Card>
        ) : (
          <div className="grid gap-4 lg:grid-cols-2">
            {s.data?.map((st) => (
              <Card key={st.id}>
                <CardHeader
                  title={
                    <span className="flex items-center gap-2">
                      {st.name} <PayStatus status={st.status} />
                    </span>
                  }
                  subtitle={`${st.code} · v${st.version} · effective ${formatDate(st.effective_from)} · ${st.employee_count} employee(s)`}
                  actions={
                    can('payroll.structure.manage') ? (
                      <Button size="sm" variant="ghost" icon={<Pencil className="h-3.5 w-3.5" />} onClick={() => setEditing(st)}>
                        Edit
                      </Button>
                    ) : undefined
                  }
                />
                <div className="mb-3 flex flex-wrap gap-1 text-xs">
                  <Badge tone="gray">{PROFILE[st.statutory_profile]}</Badge>
                  {st.grade_ids.map((g) => (
                    <Badge key={g} tone="blue">
                      {grades.data?.find((x) => x.id === g)?.code ?? g}
                    </Badge>
                  ))}
                  {st.facility_id && <Badge tone="purple">{fac.data?.find((f) => f.id === st.facility_id)?.name ?? st.facility_id}</Badge>}
                  {!st.grade_ids.length && !st.facility_id && <Badge>Assigned individually</Badge>}
                </div>
                <ol className="flex flex-wrap gap-1.5">
                  {st.component_codes.map((code, i) => {
                    const c = compBy(code);
                    return (
                      <li key={code} className={`rounded-md px-2 py-0.5 font-mono text-xs ring-1 ring-inset ${c?.type === 'deduction' ? 'bg-red-50 text-red-700 ring-red-200' : c?.category === 'hospital' ? 'bg-teal-50 text-teal-700 ring-teal-200' : 'bg-emerald-50 text-emerald-700 ring-emerald-200'}`} title={c?.name}>
                        {i + 1}. {code}
                      </li>
                    );
                  })}
                </ol>
              </Card>
            ))}
          </div>
        )}
      </QueryState>
      {editing && <StructureDrawer structure={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
    </div>
  );
}

function StructureDrawer({ structure, onClose }: { structure: SalaryStructure | null; onClose: () => void }) {
  const comps = useComponents();
  const grades = useGrades();
  const fac = useFacilities();
  const save = useSaveStructure();
  const [d, setD] = useState<Partial<SalaryStructure>>(
    structure ?? { name: '', code: '', grade_ids: [], facility_id: null, statutory_profile: 'employee', component_codes: ['BASIC', 'HRA', 'SPL', 'PF', 'ESI', 'PT', 'TDS'].filter((c) => comps.data?.some((x) => x.code === c)), effective_from: new Date().toISOString().slice(0, 10) },
  );
  const [errors, setErrors] = useState<Record<string, string>>({});
  const toggle = (k: 'grade_ids' | 'component_codes', v: string) => setD((x) => ({ ...x, [k]: (x[k] ?? []).includes(v) ? (x[k] ?? []).filter((y) => y !== v) : [...(x[k] ?? []), v] }));
  const ordered = useMemo(() => (comps.data ?? []).filter((c) => d.component_codes?.includes(c.code)).sort((a, b) => a.order - b.order), [comps.data, d.component_codes]);
  return (
    <Drawer
      open
      onClose={onClose}
      width="xl"
      title={structure ? `Edit ${structure.name}` : 'New salary structure'}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            loading={save.isPending}
            onClick={() => {
              const missing: Record<string, string> = {};
              if (!d.name?.trim()) missing.name = 'Required';
              if (!d.code?.trim()) missing.code = 'Required';
              if (!d.component_codes?.length) missing.component_codes = comps.data?.length ? 'Choose at least one component' : 'This company has no salary components yet. Create them on the Components tab first.';
              setErrors(missing);
              if (Object.keys(missing).length) return;
              save.mutate(d, {
                onSuccess: onClose,
                onError: (e) => {
                  handleFormError(e);
                  setErrors(fieldErrors(e));
                },
              });
            }}
          >
            {structure ? `Save as v${structure.version + 1}` : 'Create structure'}
          </Button>
        </>
      }
    >
      <div className="space-y-5">
        <FormGrid>
          <Field label="Name" required error={errors.name}>
            <Input value={d.name ?? ''} onChange={(e) => setD({ ...d, name: e.target.value })} />
          </Field>
          <Field label="Code" required error={errors.code}>
            <Input value={d.code ?? ''} onChange={(e) => setD({ ...d, code: e.target.value.toUpperCase() })} placeholder="STR-XXX" />
          </Field>
          <Field label="Statutory profile">
            <Select value={d.statutory_profile} onChange={(e) => setD({ ...d, statutory_profile: e.target.value as SalaryStructure['statutory_profile'] })} options={Object.entries(PROFILE).map(([value, label]) => ({ value, label }))} />
          </Field>
          <Field label="Facility (optional)">
            <Select placeholder="All facilities" value={d.facility_id ?? ''} onChange={(e) => setD({ ...d, facility_id: e.target.value || null })} options={toOptions(fac.data)} />
          </Field>
          <Field label="Effective from" required error={errors.effective_from}>
            <Input type="date" value={d.effective_from ?? ''} onChange={(e) => setD({ ...d, effective_from: e.target.value })} />
          </Field>
        </FormGrid>
        <Field label="Grades">
          <div className="flex flex-wrap gap-3">
            {(grades.data ?? []).map((g) => (
              <Checkbox key={g.id} label={`${g.code} — ${g.name}`} checked={d.grade_ids?.includes(g.id)} onChange={() => toggle('grade_ids', g.id)} />
            ))}
          </div>
        </Field>
        <Field label="Components" required error={errors.component_codes} hint="Evaluation order comes from each component's order number.">
          <div className="grid gap-2 sm:grid-cols-2">
            {(comps.data ?? []).map((c) => (
              <Checkbox key={c.code} label={<span><span className="font-mono text-xs">{c.code}</span> — {c.name}</span>} checked={d.component_codes?.includes(c.code)} onChange={() => toggle('component_codes', c.code)} />
            ))}
          </div>
        </Field>
        {d.statutory_profile === 'employee' && !d.component_codes?.includes('BASIC') && <Alert tone="red">Mandatory component BASIC is missing.</Alert>}
        <Card className="bg-slate-50/60">
          <CardHeader title="Evaluation order" />
          <ol className="list-decimal space-y-0.5 pl-5 text-sm">
            {ordered.map((c) => (
              <li key={c.code}>
                <span className="font-mono text-xs">{c.code}</span> · {c.name} <span className="text-xs text-ink-muted">({c.type})</span>
              </li>
            ))}
          </ol>
        </Card>
      </div>
    </Drawer>
  );
}

export function EmployeeSalariesTab() {
  const nav = useNavigate();
  const s = useStructures();
  const [q, setQ] = useState('');
  const [structure, setStructure] = useState('');
  const [page, setPage] = useState(1);
  const rows = useEmployeeSalaries({ q: q || undefined, structure_id: structure || undefined, page, page_size: 20 });
  const cols: Column<EmployeeSalaryRow>[] = [
    { key: 'emp', header: 'Employee', cell: (r) => <EmployeeCell employee={r.employee} /> },
    { key: 'grade', header: 'Grade / type', cell: (r) => <span className="text-xs">{r.employee.grade_code} · {r.employee.employment_type?.replace(/_/g, ' ')}</span> },
    { key: 'structure', header: 'Structure', cell: (r) => r.structure_name ?? <Badge tone="red">Not assigned</Badge> },
    { key: 'ctc', header: 'Annual CTC', align: 'right', cell: (r) => <Money value={r.ctc_annual} /> },
    { key: 'gross', header: 'Monthly gross (fixed)', align: 'right', cell: (r) => <Money value={r.gross_monthly} /> },
    { key: 'eff', header: 'Effective', cell: (r) => formatDate(r.effective_from) },
    { key: 'bank', header: 'Bank', cell: (r) => <PayStatus status={r.bank_status} /> },
  ];
  return (
    <>
      <FilterBar>
        <SearchInput value={q} onChange={(v) => { setQ(v); setPage(1); }} placeholder="Search employee" className="w-64" />
        <Select placeholder="All structures" value={structure} onChange={(e) => { setStructure(e.target.value); setPage(1); }} options={(s.data ?? []).map((x) => ({ value: x.id, label: x.name }))} className="w-56" aria-label="Structure" />
      </FilterBar>
      <DataTable
        columns={cols}
        rows={rows.data?.items}
        rowKey={(r) => r.id}
        loading={rows.isLoading}
        error={rows.error ? apiErrorMessage(rows.error) : null}
        onRetry={rows.refetch}
        onRowClick={(r) => nav(`/payroll/employees/${r.employee.id}/salary`)}
        page={page}
        pageSize={20}
        total={rows.data?.total}
        onPageChange={setPage}
        empty={<EmptyState title="No employees match" />}
      />
    </>
  );
}
