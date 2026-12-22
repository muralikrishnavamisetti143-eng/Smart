import { useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Calculator, ChevronDown, Landmark, Pencil, Plus, Search, Wallet, X } from 'lucide-react';
import { useEmployeeOptions, type EmployeeRef } from '@/api/lookups';
import { usePermissions } from '@/auth/store';
import { Alert, Badge, Button, Card, CardHeader, EmptyState, Field, FormGrid, Input, PageHeader, Select, Skeleton, Textarea } from '@/components/ui';
import { apiErrorMessage } from '@/lib/http';
import { cn, formatDate, titleCase } from '@/lib/utils';
import { MoneyInput } from '@/modules/payroll/components/common';
import { fromPaise, toPaise } from '@/modules/payroll/money';
import {
  inr,
  isAmount,
  minus,
  sumLines,
  times12,
  useComponents,
  useEmployeeBank,
  usePayrollSettings,
  useSalaryPreview,
  useSalaryView,
  useSaveSalary,
  useStructures,
  type Breakdown,
  type SalarySummary,
  type TaxInfo,
} from '../payrollApi';

/* ================================================================================================ */
/* Searchable employee select (shared with BonusPage)                                               */
/* ================================================================================================ */

export function EmployeeCombo({
  value,
  onChange,
  placeholder = 'Search employee by name or ID',
  id,
  fallbackLabel,
}: {
  value: string | null;
  onChange: (id: string | null, emp?: EmployeeRef) => void;
  placeholder?: string;
  id?: string;
  fallbackLabel?: string;
}) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const [debounced, setDebounced] = useState('');
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const t = setTimeout(() => setDebounced(q.trim()), 250);
    return () => clearTimeout(t);
  }, [q]);
  useEffect(() => {
    if (!open) return;
    const h = (e: MouseEvent) => box.current && !box.current.contains(e.target as Node) && setOpen(false);
    document.addEventListener('mousedown', h);
    return () => document.removeEventListener('mousedown', h);
  }, [open]);
  const all = useEmployeeOptions({});
  const found = useEmployeeOptions({ q: debounced || undefined });
  const rows = (debounced ? found.data : all.data) ?? [];
  const selected = all.data?.find((e) => e.id === value) ?? found.data?.find((e) => e.id === value);
  const label = selected ? `${selected.name} · ${selected.employee_code}` : value ? fallbackLabel ?? 'Selected employee' : '';

  return (
    <div ref={box} className="relative w-full">
      <div className="relative">
        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-muted" />
        <Input
          id={id}
          role="combobox"
          aria-expanded={open}
          aria-autocomplete="list"
          className="w-full pl-9 pr-16"
          placeholder={label || placeholder}
          value={open ? q : label}
          onFocus={() => {
            setOpen(true);
            setQ('');
          }}
          onChange={(e) => {
            setQ(e.target.value);
            setOpen(true);
          }}
          onKeyDown={(e) => e.key === 'Escape' && setOpen(false)}
        />
        <div className="absolute right-1.5 top-1/2 flex -translate-y-1/2 items-center">
          {value && (
            <button
              type="button"
              className="rounded p-1 text-ink-muted hover:bg-slate-100"
              aria-label="Clear employee"
              onClick={() => {
                onChange(null);
                setQ('');
                setOpen(false);
              }}
            >
              <X className="h-4 w-4" />
            </button>
          )}
          <ChevronDown className="h-4 w-4 text-ink-muted" aria-hidden />
        </div>
      </div>
      {open && (
        <ul role="listbox" className="absolute z-30 mt-1 max-h-72 w-full overflow-y-auto rounded-lg border border-slate-200 bg-white py-1 shadow-lg">
          {(found.isFetching && debounced) || all.isLoading ? (
            <li className="px-3 py-2 text-sm text-ink-muted">Searching…</li>
          ) : rows.length === 0 ? (
            <li className="px-3 py-2 text-sm text-ink-muted">No employees found</li>
          ) : (
            rows.slice(0, 100).map((e) => (
              <li key={e.id}>
                <button
                  type="button"
                  role="option"
                  aria-selected={e.id === value}
                  className={cn('flex w-full flex-col items-start px-3 py-2 text-left hover:bg-slate-50', e.id === value && 'bg-brand-50')}
                  onClick={() => {
                    onChange(e.id, e);
                    setOpen(false);
                    setQ('');
                  }}
                >
                  <span className="text-sm font-medium text-ink">{e.name}</span>
                  <span className="text-xs text-ink-muted">
                    {e.employee_code}
                    {e.designation ? ` · ${e.designation}` : ''}
                    {e.department ? ` · ${e.department}` : ''}
                  </span>
                </button>
              </li>
            ))
          )}
        </ul>
      )}
    </div>
  );
}

/* ================================================================================================ */
/* Helpers                                                                                          */
/* ================================================================================================ */

type PayMethod = 'bank' | 'cash';
const PAY_LABEL: Record<PayMethod, string> = { bank: 'Bank Deposit', cash: 'Cash Only' };

/** The salary API has no payment-method field: it rides at the start of the revision reason. */
function parseReason(reason?: string | null): { method: PayMethod; notes: string } {
  const m = /^Payment: (Bank Deposit|Cash Only)(?: · ([\s\S]*))?$/.exec(reason ?? '');
  if (!m) return { method: 'bank', notes: reason ?? '' };
  return { method: m[1] === 'Cash Only' ? 'cash' : 'bank', notes: m[2] ?? '' };
}
const buildReason = (method: PayMethod, notes: string) => `Payment: ${PAY_LABEL[method]}${notes.trim() ? ` · ${notes.trim()}` : ''}`;

const monthly = (annual: string) => (isAmount(annual) ? fromPaise(Math.round(toPaise(annual) / 12)) : '');
const today = () => new Date().toISOString().slice(0, 10);
function currentFy() {
  const d = new Date();
  const start = d.getMonth() >= 3 ? d.getFullYear() : d.getFullYear() - 1;
  return `FY ${start}-${String((start + 1) % 100).padStart(2, '0')}`;
}
const isHra = (code: string, name: string) => /HRA/i.test(code) || /house rent/i.test(name);
const isBasic = (code: string, name: string) => /^BASIC/i.test(code) || /^basic/i.test(name);

type Ov = { code: string; amount: string };

/* ================================================================================================ */
/* Page                                                                                             */
/* ================================================================================================ */

export default function CompensationPage() {
  const [params, setParams] = useSearchParams();
  const employeeId = params.get('employee');
  const { can } = usePermissions();
  const canManage = can('payroll.structure.manage');
  const canBank = can(['payroll.bank.view', 'payroll.bank.verify', 'payroll.disburse']);

  const view = useSalaryView(employeeId);
  const structures = useStructures();
  const comps = useComponents();
  const settings = usePayrollSettings(employeeId);
  const bank = useEmployeeBank(employeeId, canBank);
  const preview = useSalaryPreview();
  const save = useSaveSalary(employeeId ?? '');

  const cur = view.data?.current ?? null;
  const [editing, setEditing] = useState(false);
  const [structureCode, setStructureCode] = useState('');
  const [ctc, setCtc] = useState('');
  const [method, setMethod] = useState<PayMethod>('bank');
  const [effective, setEffective] = useState(today());
  const [notes, setNotes] = useState('');
  const [ov, setOv] = useState<Ov[]>([]);
  const [result, setResult] = useState<SalarySummary | null>(null);
  const [err, setErr] = useState<string | null>(null);

  /** Load the form from the current assignment (on employee change / after save / on cancel). */
  const reset = () => {
    const r = parseReason(cur?.reason);
    setStructureCode(cur?.structure_code ?? structures.data?.[0]?.code ?? '');
    setCtc(cur?.ctc ?? '');
    setMethod(r.method);
    setNotes(cur ? r.notes : '');
    setOv(cur?.overrides ?? []);
    const min = view.data?.min_effective_from;
    setEffective(min && min > today() ? min : today());
    setResult(null);
    setErr(null);
  };
  useEffect(() => {
    setEditing(false);
    reset();
  }, [employeeId, cur?.id, !!view.data]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!structureCode && structures.data?.length) setStructureCode(cur?.structure_code ?? structures.data[0]!.code);
  }, [structures.data]); // eslint-disable-line react-hooks/exhaustive-deps

  const structure = structures.data?.find((s) => s.code === structureCode);
  const inStructure = useMemo(
    () => (comps.data ?? []).filter((c) => structure?.component_codes.includes(c.code) && ['fixed', 'percentage', 'formula'].includes(c.method) && c.status !== 'inactive'),
    [comps.data, structure],
  );
  const hraComp = inStructure.find((c) => c.type === 'earning' && isHra(c.code, c.name));
  const allowanceComps = inStructure.filter((c) => c.type === 'earning' && !isHra(c.code, c.name) && !isBasic(c.code, c.name));
  const deductionComps = inStructure.filter((c) => c.type === 'deduction');
  const allowanceCodes = new Set(allowanceComps.map((c) => c.code));
  const deductionCodes = new Set(deductionComps.map((c) => c.code));

  const getOv = (code?: string) => ov.find((o) => o.code === code)?.amount ?? '';
  const setOvAt = (code: string, amount: string) => setOv((x) => (x.some((o) => o.code === code) ? x.map((o) => (o.code === code ? { ...o, amount } : o)) : [...x, { code, amount }]));
  const rowsOf = (codes: Set<string>) => ov.map((o, i) => ({ ...o, i })).filter((o) => codes.has(o.code));
  const addRow = (list: { code: string }[]) => {
    const free = list.find((c) => !ov.some((o) => o.code === c.code));
    if (free) setOv((x) => [...x, { code: free.code, amount: '' }]);
  };

  /** Overrides sent to the server: only components of the chosen structure, with a valid amount. */
  const payloadOverrides = () => ov.filter((o) => isAmount(o.amount) && (!structure || structure.component_codes.includes(o.code))).map((o) => ({ code: o.code, amount: o.amount.trim() }));
  const badOverride = ov.some((o) => o.amount.trim() !== '' && !isAmount(o.amount));
  const ctcValid = isAmount(ctc) && toPaise(ctc) > 0;

  const calculate = () => {
    setErr(null);
    preview.mutate(
      { employee_id: employeeId ?? undefined, structure_code: structureCode || undefined, ctc: ctc.trim(), overrides: payloadOverrides() },
      { onSuccess: (s) => setResult(s), onError: (e) => setErr(apiErrorMessage(e)) },
    );
  };
  const submit = () => {
    setErr(null);
    save.mutate(
      { structure_code: structureCode || undefined, ctc: ctc.trim(), effective_from: effective, overrides: payloadOverrides(), reason: buildReason(method, notes) },
      { onSuccess: () => setEditing(false), onError: (e) => setErr(apiErrorMessage(e)) },
    );
  };

  const shown = editing ? result : result ?? view.data?.summary ?? null;
  const disabled = !editing;

  return (
    <div className="min-w-0">
      <PageHeader title="Compensation" subtitle="Annual CTC, one-time allowances and deductions, with the monthly and annual salary breakdown." />

      <Card className="mb-6">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
          <Field label="Employee Name" htmlFor="comp-emp" className="min-w-0 flex-1">
            <EmployeeCombo
              id="comp-emp"
              value={employeeId}
              onChange={(id) => {
                const next = new URLSearchParams(params);
                if (id) next.set('employee', id);
                else next.delete('employee');
                setParams(next, { replace: true });
              }}
            />
          </Field>
          {canManage && employeeId && !editing && view.data && (
            <Button
              icon={<Pencil className="h-4 w-4" />}
              onClick={() => {
                reset();
                setEditing(true);
              }}
            >
              Edit
            </Button>
          )}
          {editing && <Badge tone="amber" className="self-start sm:self-auto">Editing</Badge>}
        </div>
      </Card>

      {!employeeId ? (
        <Card>
          <EmptyState icon={Wallet} title="Choose an employee" description="Their current compensation, monthly and annual breakdown and tax details appear here." />
        </Card>
      ) : view.isLoading ? (
        <Skeleton className="h-96 w-full" />
      ) : view.error ? (
        <Alert tone="red" title="Could not load the salary">
          {apiErrorMessage(view.error)}
        </Alert>
      ) : (
        <div className="space-y-6">
          {!cur && !editing && (
            <Alert tone="amber" title="No salary assigned yet">
              Payroll skips this employee with a missing-salary exception until a CTC is saved.{canManage ? ' Click Edit to set it up.' : ''}
            </Alert>
          )}
          {view.data?.summary?.warnings?.length ? (
            <Alert tone="amber">{view.data.summary.warnings.map((w) => w.message ?? w.code).join(' · ')}</Alert>
          ) : null}

          {/* ---------------- Compensation information ---------------- */}
          <Card>
            <CardHeader
              title="Compensation Information"
              subtitle={cur ? `Current: ${inr(cur.ctc)} / year · ${cur.structure_name ?? cur.structure_code ?? ''} · effective ${formatDate(cur.effective_from)}` : undefined}
            />
            <FormGrid cols={3}>
              <Field label="CTC (Annual)" required error={ctc && !ctcValid ? 'Enter an amount like 600000' : undefined}>
                <div className="flex gap-2">
                  <div className="min-w-0 flex-1">
                    <MoneyInput value={ctc} onChange={(e) => setCtc(e.target.value)} disabled={disabled} invalid={!!ctc && !ctcValid} />
                  </div>
                  {editing && (
                    <Button variant="outline" icon={<Calculator className="h-4 w-4" />} disabled={!ctcValid || badOverride} loading={preview.isPending} onClick={calculate}>
                      Calculate
                    </Button>
                  )}
                </div>
              </Field>
              <Field label="CTC (Monthly)" hint="Per Month">
                <MoneyInput value={monthly(ctc)} readOnly disabled />
              </Field>
              <Field label="Salary structure">
                <Select
                  value={structureCode}
                  onChange={(e) => setStructureCode(e.target.value)}
                  disabled={disabled}
                  options={(structures.data ?? []).filter((s) => s.status !== 'inactive').map((s) => ({ value: s.code, label: `${s.name} (${s.code})` }))}
                  placeholder={structures.isLoading ? 'Loading…' : 'Auto (by grade)'}
                />
              </Field>
              <Field label="Payment Method">
                <div className="flex h-9 flex-wrap items-center gap-4" role="radiogroup" aria-label="Payment method">
                  {(['bank', 'cash'] as PayMethod[]).map((m) => (
                    <label key={m} className={cn('inline-flex items-center gap-2 text-sm text-ink-soft', !disabled && 'cursor-pointer')}>
                      <input type="radio" name="pay-method" className="h-4 w-4 text-brand-600" checked={method === m} disabled={disabled} onChange={() => setMethod(m)} />
                      {PAY_LABEL[m]}
                    </label>
                  ))}
                </div>
              </Field>
              <Field label="Effective from" required hint={view.data?.min_effective_from ? `Earliest allowed: ${formatDate(view.data.min_effective_from)}` : undefined}>
                <Input type="date" value={editing ? effective : cur?.effective_from ?? ''} min={view.data?.min_effective_from ?? undefined} onChange={(e) => setEffective(e.target.value)} disabled={disabled} />
              </Field>
              <Field label="Notes" className="sm:col-span-2 lg:col-span-1">
                <Textarea rows={1} value={notes} onChange={(e) => setNotes(e.target.value)} disabled={disabled} placeholder="Reason for the revision" />
              </Field>
            </FormGrid>
            {method === 'bank' && (
              <div className="mt-4 rounded-lg border border-slate-200 bg-slate-50 p-3">
                <p className="mb-2 flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-ink-muted">
                  <Landmark className="h-4 w-4" /> Bank Details
                </p>
                {!canBank ? (
                  <p className="text-sm text-ink-muted">Bank details are visible to payroll bank verifiers only.</p>
                ) : bank.isLoading ? (
                  <Skeleton className="h-10 w-full" />
                ) : bank.error ? (
                  <p className="text-sm text-ink-muted">{apiErrorMessage(bank.error)}</p>
                ) : bank.data ? (
                  <div className="grid gap-2 text-sm sm:grid-cols-2 lg:grid-cols-4">
                    <Kv label="Bank" value={bank.data.bank_name} />
                    <Kv label="Account no." value={bank.data.account_masked} mono />
                    <Kv label="IFSC" value={bank.data.ifsc} mono />
                    <Kv label="Account holder" value={bank.data.account_holder_name} />
                  </div>
                ) : (
                  <p className="text-sm text-amber-700">No verified bank account on file — salary cannot be credited until one is added and verified.</p>
                )}
              </div>
            )}
          </Card>

          {/* ---------------- One-time allowances / deductions ---------------- */}
          <div className={cn('grid gap-6', deductionComps.length > 0 && 'lg:grid-cols-2')}>
            <Card>
              <CardHeader title="Allowances (One Time Entry)" subtitle="Monthly amounts that replace the structure's calculation for this employee." />
              {!structure ? (
                <p className="text-sm text-ink-muted">Choose a salary structure to see its allowances.</p>
              ) : (
                <div className="space-y-4">
                  {hraComp && (
                    <Field
                      label={`${hraComp.name} (HRA)`}
                      hint={
                        settings.data && settings.data.hra_mode !== 'structure'
                          ? `Payroll settings: ${settings.data.hra_mode === 'custom' ? `${settings.data.hra_percent ?? '—'}% of basic` : `${titleCase(settings.data.hra_mode.replace('_', ' '))} (${settings.data.hra_mode === 'metro' ? 50 : 40}% of basic)`}. Leave blank to use it.`
                          : 'Leave blank to use the structure calculation.'
                      }
                    >
                      <MoneyInput value={getOv(hraComp.code)} onChange={(e) => setOvAt(hraComp.code, e.target.value)} disabled={disabled} invalid={!!getOv(hraComp.code) && !isAmount(getOv(hraComp.code))} />
                    </Field>
                  )}
                  <OverrideRows label="Special Allowance" rows={rowsOf(allowanceCodes)} options={allowanceComps} disabled={disabled} setOv={setOv} />
                  {editing && allowanceComps.some((c) => !ov.some((o) => o.code === c.code)) && (
                    <Button variant="ghost" size="sm" icon={<Plus className="h-4 w-4" />} onClick={() => addRow(allowanceComps)}>
                      Add allowance
                    </Button>
                  )}
                  {!hraComp && !allowanceComps.length && <p className="text-sm text-ink-muted">This structure has no adjustable allowances.</p>}
                  {!editing && !rowsOf(allowanceCodes).length && !getOv(hraComp?.code) && (hraComp || allowanceComps.length > 0) && <p className="text-sm text-ink-muted">No one-time allowances — structure defaults apply.</p>}
                </div>
              )}
            </Card>
            {deductionComps.length > 0 && (
              <Card>
                <CardHeader title="Deductions (One Time Entry)" subtitle="Statutory PF, PT and TDS are calculated automatically." />
                <div className="space-y-4">
                  <OverrideRows label="Deduction" rows={rowsOf(deductionCodes)} options={deductionComps} disabled={disabled} setOv={setOv} />
                  {editing && deductionComps.some((c) => !ov.some((o) => o.code === c.code)) && (
                    <Button variant="ghost" size="sm" icon={<Plus className="h-4 w-4" />} onClick={() => addRow(deductionComps)}>
                      Add deduction
                    </Button>
                  )}
                  {!rowsOf(deductionCodes).length && !editing && <p className="text-sm text-ink-muted">No one-time deductions.</p>}
                </div>
              </Card>
            )}
          </div>

          {err && <Alert tone="red">{err}</Alert>}

          {/* ---------------- Breakdown ---------------- */}
          {shown ? (
            <>
              {editing && result && <p className="text-xs text-ink-muted">Preview — not saved yet.</p>}
              <div className="grid gap-6 lg:grid-cols-2">
                <BreakdownCard title="MONTHLY BREAKDOWN" b={shown.monthly} />
                <BreakdownCard title="ANNUAL BREAKDOWN" b={shown.annual} note={shown.annualFromServer ? undefined : 'Monthly × 12'} />
              </div>
              <TaxCard tax={shown.tax} b={shown} />
            </>
          ) : (
            editing && (
              <Card>
                <EmptyState icon={Calculator} title="Enter the annual CTC and click Calculate" description="The server works out the component breakup, PF, professional tax and TDS." />
              </Card>
            )
          )}

          {editing && (
            <div className="sticky bottom-0 z-10 -mx-1 flex flex-wrap justify-end gap-2 rounded-xl border border-slate-200 bg-white/95 p-3 shadow-card backdrop-blur">
              <Button
                variant="outline"
                onClick={() => {
                  reset();
                  setEditing(false);
                }}
              >
                Cancel
              </Button>
              <Button disabled={!ctcValid || !effective || badOverride} loading={save.isPending} onClick={submit}>
                Save
              </Button>
            </div>
          )}

          {!editing && (view.data?.history.length ?? 0) > 1 && (
            <Card>
              <CardHeader title="Revision history" />
              <ul className="divide-y divide-slate-100 text-sm">
                {view.data!.history.map((h) => (
                  <li key={h.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                    <span className="text-ink-soft">
                      {formatDate(h.effective_from)} → {h.effective_to ? formatDate(h.effective_to) : <Badge tone="green">Current</Badge>}
                    </span>
                    <span className="text-ink-muted">{h.structure_name}</span>
                    <span className="font-medium tabular-nums text-ink">{inr(h.ctc)}</span>
                  </li>
                ))}
              </ul>
            </Card>
          )}
        </div>
      )}
    </div>
  );
}

function Kv({ label, value, mono }: { label: string; value?: string | null; mono?: boolean }) {
  return (
    <div className="min-w-0">
      <p className="text-xs text-ink-muted">{label}</p>
      <p className={cn('truncate font-medium text-ink', mono && 'font-mono')}>{value || '—'}</p>
    </div>
  );
}

function OverrideRows({
  label,
  rows,
  options,
  disabled,
  setOv,
}: {
  label: string;
  rows: (Ov & { i: number })[];
  options: { code: string; name: string }[];
  disabled: boolean;
  setOv: React.Dispatch<React.SetStateAction<Ov[]>>;
}) {
  return (
    <>
      {rows.map((r) => (
        <div key={r.i} className="grid grid-cols-1 gap-2 sm:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_auto] sm:items-end">
          <Field label={label}>
            <Select
              value={r.code}
              disabled={disabled}
              onChange={(e) => setOv((x) => x.map((o, j) => (j === r.i ? { ...o, code: e.target.value } : o)))}
              options={options.map((c) => ({ value: c.code, label: c.name, disabled: c.code !== r.code && rows.some((o) => o.code === c.code) }))}
            />
          </Field>
          <Field label="Amount (monthly)">
            <MoneyInput value={r.amount} disabled={disabled} invalid={!!r.amount && !isAmount(r.amount)} onChange={(e) => setOv((x) => x.map((o, j) => (j === r.i ? { ...o, amount: e.target.value } : o)))} />
          </Field>
          {!disabled && (
            <Button variant="ghost" size="icon" aria-label={`Remove ${label}`} onClick={() => setOv((x) => x.filter((_, j) => j !== r.i))}>
              <X className="h-4 w-4" />
            </Button>
          )}
        </div>
      ))}
    </>
  );
}

function Row({ label, value, strong, muted, indent }: { label: string; value: string; strong?: boolean; muted?: boolean; indent?: boolean }) {
  return (
    <div className={cn('flex items-center justify-between gap-3 py-1.5 text-sm', strong ? 'font-semibold text-ink' : 'text-ink-soft', muted && 'text-ink-muted', indent && 'pl-3')}>
      <span className="min-w-0 truncate">{label}</span>
      <span className="shrink-0 tabular-nums">{inr(value)}</span>
    </div>
  );
}

function BreakdownCard({ title, b, note }: { title: string; b: Breakdown; note?: string }) {
  const employerTotal = sumLines(b.employer);
  const grossSalary = minus(b.ctc, employerTotal);
  return (
    <Card>
      <CardHeader title={<span className="tracking-wide">{title}</span>} subtitle={note} />
      <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-emerald-700">Earnings</p>
      <div className="divide-y divide-slate-100">
        <Row label="CTC" value={b.ctc} strong />
        {b.employer.map((l) => (
          <Row key={l.code} label={/PF/i.test(l.code) ? 'Employer PF Contribution' : l.name} value={l.amount} muted indent />
        ))}
        <Row label="Gross Salary" value={grossSalary} strong />
        {b.earnings.map((l) => (
          <Row key={l.code} label={l.name} value={l.amount} indent />
        ))}
        <Row label="Gross Earnings" value={b.gross} strong />
      </div>
      <p className="mb-1 mt-4 text-xs font-semibold uppercase tracking-wide text-red-700">Deductions</p>
      <div className="divide-y divide-slate-100">
        {b.deductions.length ? b.deductions.map((l) => <Row key={l.code} label={/^PF/i.test(l.code) ? 'Employee PF' : l.name} value={l.amount} indent />) : <p className="py-1.5 text-sm text-ink-muted">No deductions</p>}
        <Row label="Total Deductions" value={b.total_deductions} strong />
      </div>
      <div className="mt-4 flex items-center justify-between gap-3 rounded-lg bg-emerald-50 px-4 py-3 text-emerald-800">
        <span className="text-sm font-semibold">Net Salary</span>
        <span className="text-lg font-bold tabular-nums">{inr(b.net)}</span>
      </div>
    </Card>
  );
}

function TaxCard({ tax, b }: { tax: TaxInfo | null; b: SalarySummary }) {
  const tdsLine = b.monthly.deductions.find((l) => /^TDS|INCOME_TAX|^IT$/i.test(l.code));
  const monthlyTds = tax?.monthly_tds ?? tdsLine?.amount ?? '0.00';
  const annualTax = tax?.annual_tax ?? times12(monthlyTds);
  const items = [
    { label: 'Tax regime', value: tax?.regime ? titleCase(tax.regime.replace(/_/g, ' ')) : 'Default' },
    { label: 'Taxable income (annual)', value: tax?.taxable_income != null ? inr(tax.taxable_income) : '—' },
    { label: 'Annual tax', value: inr(annualTax) },
    { label: 'Monthly TDS', value: inr(monthlyTds) },
  ];
  return (
    <Card>
      <CardHeader title={`TAX DETAILS — ${tax?.fy ?? currentFy()}`} subtitle={tax ? undefined : 'Estimated from the monthly TDS line'} />
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {items.map((i) => (
          <div key={i.label} className="rounded-lg border border-slate-200 p-3">
            <p className="text-xs text-ink-muted">{i.label}</p>
            <p className="mt-1 font-semibold tabular-nums text-ink">{i.value}</p>
          </div>
        ))}
      </div>
    </Card>
  );
}
