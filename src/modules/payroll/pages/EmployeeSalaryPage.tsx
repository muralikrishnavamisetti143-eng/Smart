import { useEffect, useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { History, Pencil } from 'lucide-react';
import { Alert, Badge, Button, Card, CardHeader, DataTable, DescriptionList, EmptyState, Field, FormGrid, Input, PageHeader, Select, type Column } from '@/components/ui';
import { usePermissions } from '@/auth/store';
import { apiErrorCode, apiErrorMessage } from '@/lib/http';
import { formatDate, formatDateTime } from '@/lib/utils';
import { previewSalary, useAssignSalary, useComponents, useEmployeeSalary, useStructures } from '../api';
import { BreakupTable, EmployeeCell, Money, MoneyInput, QueryState, fieldErrors, moneyStr, periodLabel } from '../components/common';
import type { BreakupLine, EmployeeSalaryDetail, SalaryBreakup } from '../types';

/** Exact x12 on decimal strings (no float maths on money). */
const yearly = (v: string) => {
  const paise = (BigInt(Math.round(Number(v) * 100)) * 12n).toString().padStart(3, '0');
  return `${paise.slice(0, -2)}.${paise.slice(-2)}`;
};
const yearlyLines = (lines: BreakupLine[]) => lines.map((l) => ({ ...l, amount: yearly(l.amount) }));

export default function EmployeeSalaryPage() {
  const { id = '' } = useParams();
  const q = useEmployeeSalary(id);
  const { can } = usePermissions();
  const [editing, setEditing] = useState(false);
  const d = q.data;
  return (
    <div>
      <PageHeader
        breadcrumbs={
          <Link to="/payroll/salary-setup?tab=employees" className="hover:underline">
            Salary setup › Employee salaries
          </Link>
        }
        title="Salary assignment"
        actions={
          can('payroll.structure.manage') && d && !editing ? (
            <Button icon={<Pencil className="h-4 w-4" />} onClick={() => setEditing(true)}>
              {d.current ? 'Revise salary' : 'Assign salary'}
            </Button>
          ) : undefined
        }
      />
      <QueryState isLoading={q.isLoading} error={q.error} onRetry={q.refetch}>
        {d && (
          <div className="space-y-6">
            <Card>
              <div className="flex flex-wrap items-center justify-between gap-4">
                <EmployeeCell employee={d.employee} sub={`${d.employee.employee_code} · ${d.employee.designation ?? ''} · grade ${d.employee.grade_code} · ${d.employee.employment_type?.replace(/_/g, ' ')}`} />
                {d.last_locked_period && <Badge tone="purple">Last locked payroll: {periodLabel(d.last_locked_period)}</Badge>}
              </div>
            </Card>
            {editing && <AssignForm detail={d} onDone={() => setEditing(false)} />}
            {d.current && d.breakup ? (
              <div className="grid gap-6 xl:grid-cols-3">
                <div className="space-y-6 xl:col-span-2">
                <Card>
                  <CardHeader title="Monthly breakup (fixed components)" subtitle={`${d.current.structure_name} · effective ${formatDate(d.current.effective_from)} · CTC ≠ take-home`} />
                  <BreakupTable earnings={d.breakup.earnings} deductions={d.breakup.deductions} employer={d.breakup.employer} gross={d.breakup.gross_monthly} deductionsTotal={d.breakup.deductions_monthly} net={d.breakup.net_monthly} netLabel="Estimated monthly take-home" />
                </Card>
                <Card>
                  <CardHeader title="Annual breakdown" subtitle="Fixed components for 12 months" />
                  <BreakupTable earnings={yearlyLines(d.breakup.earnings)} deductions={yearlyLines(d.breakup.deductions)} employer={yearlyLines(d.breakup.employer)} gross={yearly(d.breakup.gross_monthly)} deductionsTotal={yearly(d.breakup.deductions_monthly)} net={yearly(d.breakup.net_monthly)} netLabel="Estimated annual take-home" />
                </Card>
                </div>
                <div className="space-y-6">
                  <Card>
                    <CardHeader title="Assignment" />
                    <DescriptionList
                      cols={1}
                      items={[
                        { label: 'Annual CTC', value: <Money value={d.current.ctc_annual} strong /> },
                        { label: 'Monthly CTC', value: <Money value={d.breakup.ctc_monthly} /> },
                        { label: 'Structure', value: d.current.structure_name },
                        { label: 'Overrides', value: d.current.overrides.length ? d.current.overrides.map((o) => `${o.code} ₹${o.amount}`).join(', ') : 'None' },
                        { label: 'Last updated', value: `${d.current.updated_by_name ?? '—'} · ${formatDateTime(d.current.updated_at)}` },
                      ]}
                    />
                  </Card>
                  {d.breakup.variable.length > 0 && (
                    <Card>
                      <CardHeader title="Variable hospital pay" subtitle="Paid on actuals from roster / attendance each run" />
                      <ul className="space-y-1 text-sm">
                        {d.breakup.variable.map((v) => (
                          <li key={v.code} className="flex justify-between gap-3">
                            <span>{v.name}</span>
                            <span className="text-xs text-ink-muted">{v.note}</span>
                          </li>
                        ))}
                      </ul>
                    </Card>
                  )}
                </div>
              </div>
            ) : (
              !editing && (
                <Card>
                  <EmptyState title="No salary assigned" description="Payroll raises a MISSING_SALARY exception for this employee until a structure and CTC are assigned." action={can('payroll.structure.manage') ? <Button onClick={() => setEditing(true)}>Assign salary</Button> : undefined} />
                </Card>
              )
            )}
            <HistoryTable rows={d.history} />
          </div>
        )}
      </QueryState>
    </div>
  );
}

function HistoryTable({ rows }: { rows: EmployeeSalaryDetail['history'] }) {
  const cols: Column<EmployeeSalaryDetail['history'][number]>[] = [
    { key: 'from', header: 'Effective from', cell: (r) => formatDate(r.effective_from) },
    { key: 'to', header: 'To', cell: (r) => (r.effective_to ? formatDate(r.effective_to) : <Badge tone="green">Current</Badge>) },
    { key: 'structure', header: 'Structure', cell: (r) => r.structure_name },
    { key: 'ctc', header: 'Annual CTC', align: 'right', cell: (r) => <Money value={r.ctc_annual} /> },
    { key: 'by', header: 'Updated by', cell: (r) => r.updated_by_name },
  ];
  return (
    <div>
      <h3 className="mb-2 flex items-center gap-2 text-sm font-semibold text-ink">
        <History className="h-4 w-4" /> Revision history
      </h3>
      <DataTable dense columns={cols} rows={rows} rowKey={(r) => r.id} empty={<EmptyState title="No history" />} />
    </div>
  );
}

function AssignForm({ detail, onDone }: { detail: EmployeeSalaryDetail; onDone: () => void }) {
  const structures = useStructures();
  const comps = useComponents();
  const save = useAssignSalary(detail.employee.id);
  const [structureId, setStructureId] = useState(detail.current?.structure_id ?? '');
  const [ctc, setCtc] = useState(detail.current?.ctc_annual ?? '');
  const [eff, setEff] = useState(detail.min_effective_from && detail.min_effective_from > new Date().toISOString().slice(0, 10) ? detail.min_effective_from : new Date().toISOString().slice(0, 10));
  const [overrides, setOverrides] = useState<{ code: string; amount: string }[]>(detail.current?.overrides ?? []);
  const [preview, setPreview] = useState<SalaryBreakup | null>(null);
  const [pErr, setPErr] = useState<string | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const st = structures.data?.find((s) => s.id === structureId);
  const overridable = useMemo(() => (comps.data ?? []).filter((c) => st?.component_codes.includes(c.code) && ['fixed', 'percentage', 'formula'].includes(c.method) && c.type === 'earning'), [comps.data, st]);
  const valid = !!structureId && moneyStr.safeParse(ctc).success && overrides.every((o) => o.code && moneyStr.safeParse(o.amount).success);

  useEffect(() => {
    if (!valid) return setPreview(null);
    const t = setTimeout(async () => {
      try {
        setPErr(null);
        setPreview(await previewSalary({ structure_id: structureId, ctc_annual: ctc, overrides }));
      } catch (e) {
        setPErr(apiErrorMessage(e));
      }
    }, 350);
    return () => clearTimeout(t);
  }, [structureId, ctc, JSON.stringify(overrides), valid]); // eslint-disable-line react-hooks/exhaustive-deps

  const err = save.error;
  return (
    <Card>
      <CardHeader title={detail.current ? 'Revise salary' : 'Assign salary'} subtitle="Effective-dated; cannot predate a locked payroll — retro differences are paid as arrears in the next open run." />
      <div className="grid gap-6 xl:grid-cols-2">
        <div className="space-y-4">
          <FormGrid>
            <Field label="Salary structure" required error={errors.structure_id}>
              <Select placeholder="Choose structure" value={structureId} onChange={(e) => setStructureId(e.target.value)} options={(structures.data ?? []).map((s) => ({ value: s.id, label: `${s.name} (${s.code})` }))} />
            </Field>
            <Field label="Annual CTC" required error={errors.ctc_annual ?? (ctc && !moneyStr.safeParse(ctc).success ? 'Enter an amount like 600000.00' : undefined)}>
              <MoneyInput value={ctc} onChange={(e) => setCtc(e.target.value)} />
            </Field>
            <Field label="Effective from" required error={errors.effective_from} hint={detail.min_effective_from ? `Earliest allowed: ${formatDate(detail.min_effective_from)}` : undefined}>
              <Input type="date" value={eff} min={detail.min_effective_from ?? undefined} onChange={(e) => setEff(e.target.value)} />
            </Field>
          </FormGrid>
          <div>
            <div className="mb-2 flex items-center justify-between">
              <p className="text-xs font-medium text-ink-soft">Individual overrides (monthly)</p>
              <Button size="sm" variant="ghost" disabled={!overridable.length} onClick={() => setOverrides((o) => [...o, { code: overridable[0]!.code, amount: '' }])}>
                + Add override
              </Button>
            </div>
            {overrides.map((o, i) => (
              <div key={i} className="mb-2 grid grid-cols-[1.5fr_1fr_auto] gap-2">
                <Select aria-label="Component" value={o.code} onChange={(e) => setOverrides((x) => x.map((y, j) => (j === i ? { ...y, code: e.target.value } : y)))} options={overridable.map((c) => ({ value: c.code, label: `${c.code} — ${c.name}` }))} />
                <MoneyInput aria-label="Amount" value={o.amount} invalid={!!o.amount && !moneyStr.safeParse(o.amount).success} onChange={(e) => setOverrides((x) => x.map((y, j) => (j === i ? { ...y, amount: e.target.value } : y)))} />
                <Button variant="ghost" size="sm" aria-label="Remove override" onClick={() => setOverrides((x) => x.filter((_, j) => j !== i))}>
                  ✕
                </Button>
              </div>
            ))}
          </div>
          {err && apiErrorCode(err) === 'RUN_LOCKED' && (
            <Alert tone="red" title="Effective date is in a locked period">
              {apiErrorMessage(err)}
            </Alert>
          )}
          <div className="flex gap-2">
            <Button variant="outline" onClick={onDone}>
              Cancel
            </Button>
            <Button
              disabled={!valid || !eff}
              loading={save.isPending}
              onClick={() =>
                save.mutate(
                  { structure_id: structureId, ctc_annual: ctc, effective_from: eff, overrides },
                  {
                    onSuccess: onDone,
                    onError: (e) => {
                      setErrors(fieldErrors(e));
                      if (apiErrorCode(e) !== 'RUN_LOCKED') setErrors((x) => ({ ...x, _: apiErrorMessage(e) }));
                    },
                  },
                )
              }
            >
              Save assignment
            </Button>
          </div>
          {errors._ && <Alert tone="red">{errors._}</Alert>}
        </div>
        <div>
          <p className="mb-2 text-xs font-medium text-ink-soft">Breakup preview (server-calculated)</p>
          {pErr ? <Alert tone="red">{pErr}</Alert> : preview ? <BreakupTable earnings={preview.earnings} deductions={preview.deductions} employer={preview.employer} gross={preview.gross_monthly} deductionsTotal={preview.deductions_monthly} net={preview.net_monthly} netLabel="Estimated take-home" /> : <EmptyState title="Choose a structure and CTC to preview" />}
        </div>
      </div>
    </Card>
  );
}
