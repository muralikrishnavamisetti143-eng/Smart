import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Gift, Pencil, Plus, Trash2 } from 'lucide-react';
import { usePermissions } from '@/auth/store';
import { Alert, Badge, Button, Card, CardHeader, ConfirmDialog, DataTable, EmptyState, Field, FormGrid, Input, Modal, PageHeader, Select, Textarea, type Column } from '@/components/ui';
import { apiErrorMessage } from '@/lib/http';
import { cn } from '@/lib/utils';
import { MoneyInput, periodLabel } from '@/modules/payroll/components/common';
import { fromPaise, toPaise } from '@/modules/payroll/money';
import { inr, isAmount, pctOf, useBonusTypes, useBonuses, useDeleteBonus, useSaveBonus, type Bonus } from '../payrollApi';
import { EmployeeCombo } from './CompensationPage';

const thisMonth = () => new Date().toISOString().slice(0, 7);
const PAGE_SIZE = 20;

export default function BonusPage() {
  const [params, setParams] = useSearchParams();
  const employeeId = params.get('employee');
  const { can } = usePermissions();
  const canManage = can(['payroll.structure.manage', 'payroll.run']);
  const [page, setPage] = useState(1);
  const [month, setMonth] = useState(thisMonth());
  const [modal, setModal] = useState<{ record?: Bonus } | null>(null);
  const [toDelete, setToDelete] = useState<Bonus | null>(null);
  useEffect(() => setPage(1), [employeeId]);

  const list = useBonuses({ employee_id: employeeId ?? undefined, page, page_size: PAGE_SIZE });
  const monthList = useBonuses({ employee_id: employeeId ?? undefined, period: month, page: 1, page_size: 200 });
  const del = useDeleteBonus();

  const totals = useMemo(() => {
    const items = monthList.data?.items ?? [];
    const sum = (f: (b: Bonus) => string) => fromPaise(items.reduce((a, b) => a + toPaise(f(b)), 0));
    return { count: items.length, amount: sum((b) => b.amount), tax: sum((b) => b.tax_amount), net: sum((b) => b.net_amount), pending: items.filter((b) => b.status === 'pending').length };
  }, [monthList.data]);

  const cols: Column<Bonus>[] = [
    ...(!employeeId
      ? [
          {
            key: 'employee',
            header: 'Employee',
            cell: (r: Bonus) => (
              <button className="text-left" onClick={() => setParams({ employee: r.employee_id }, { replace: true })}>
                <span className="block font-medium text-ink hover:underline">{r.employee_name}</span>
                <span className="text-xs text-ink-muted">{r.employee_code}</span>
              </button>
            ),
          },
        ]
      : []),
    { key: 'period', header: 'Payment Month', cell: (r) => <span className="whitespace-nowrap">{periodLabel(r.period)}</span> },
    { key: 'type', header: 'Bonus Type', cell: (r) => <span className="whitespace-nowrap">{r.bonus_type}</span> },
    { key: 'amount', header: 'Amount', align: 'right', cell: (r) => <span className="tabular-nums">{inr(r.amount)}</span> },
    { key: 'tax', header: 'Tax', align: 'right', cell: (r) => <span className="whitespace-nowrap tabular-nums">{r.tax_enabled ? `${inr(r.tax_amount)} (${r.tax_rate}%)` : '—'}</span> },
    { key: 'net', header: 'Net Bonus', align: 'right', cell: (r) => <span className="font-semibold tabular-nums text-ink">{inr(r.net_amount)}</span> },
    { key: 'status', header: 'Status', cell: (r) => <Badge tone={r.status === 'paid' ? 'green' : 'amber'}>{r.status === 'paid' ? 'Paid' : 'Pending'}</Badge> },
    {
      key: 'action',
      header: 'Action',
      align: 'right',
      cell: (r) =>
        r.status === 'pending' && canManage ? (
          <div className="flex justify-end gap-1">
            <Button variant="ghost" size="icon" aria-label="Edit bonus" onClick={() => setModal({ record: r })}>
              <Pencil className="h-4 w-4" />
            </Button>
            <Button variant="ghost" size="icon" aria-label="Delete bonus" onClick={() => setToDelete(r)}>
              <Trash2 className="h-4 w-4 text-red-600" />
            </Button>
          </div>
        ) : (
          <span className="text-xs text-ink-muted">—</span>
        ),
    },
  ];

  return (
    <div className="min-w-0">
      <PageHeader title="Bonus / Incentive" subtitle="One-time bonuses and incentives paid with a month's salary." />

      <Card className="mb-6">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
          <Field label="Employee" htmlFor="bonus-emp" className="min-w-0 flex-1">
            <EmployeeCombo
              id="bonus-emp"
              value={employeeId}
              placeholder="All employees — search to filter"
              onChange={(id) => {
                const next = new URLSearchParams(params);
                if (id) next.set('employee', id);
                else next.delete('employee');
                setParams(next, { replace: true });
              }}
            />
          </Field>
          {canManage && (
            <Button icon={<Plus className="h-4 w-4" />} onClick={() => setModal({})}>
              Add Bonus / Incentive
            </Button>
          )}
        </div>
      </Card>

      <div className="grid gap-6 lg:grid-cols-3">
        <div className="min-w-0 lg:col-span-2">
          <h3 className="mb-2 text-sm font-semibold text-ink">Bonus History{!employeeId && <span className="ml-1 font-normal text-ink-muted">— all employees</span>}</h3>
          <DataTable
            dense
            columns={cols}
            rows={list.data?.items}
            rowKey={(r) => r.id}
            loading={list.isLoading}
            error={list.error ? apiErrorMessage(list.error) : null}
            onRetry={list.refetch}
            page={page}
            pageSize={PAGE_SIZE}
            total={list.data?.total}
            onPageChange={setPage}
            empty={<EmptyState icon={Gift} title="No bonuses yet" description={canManage ? 'Use “Add Bonus / Incentive” to record one.' : undefined} />}
          />
        </div>
        <Card className="h-fit">
          <CardHeader title="Monthly Breakdown" subtitle={employeeId ? 'Bonuses for this employee' : 'All employees'} />
          <Field label="Month" htmlFor="bonus-month">
            <Input id="bonus-month" type="month" value={month} onChange={(e) => setMonth(e.target.value || thisMonth())} />
          </Field>
          <div className="mt-4 divide-y divide-slate-100 text-sm">
            <Line label={`Bonus total (${totals.count})`} value={inr(totals.amount)} />
            <Line label="Tax" value={inr(totals.tax)} className="text-red-700" />
          </div>
          <div className="mt-3 flex items-center justify-between rounded-lg bg-emerald-50 px-4 py-3 text-emerald-800">
            <span className="text-sm font-semibold">Net bonus</span>
            <span className="text-lg font-bold tabular-nums">{inr(totals.net)}</span>
          </div>
          {totals.pending > 0 && <p className="mt-3 text-xs text-ink-muted">{totals.pending} pending — paid with the {periodLabel(month)} payroll run.</p>}
        </Card>
      </div>

      {modal && <BonusModal record={modal.record} employeeId={employeeId} onClose={() => setModal(null)} />}
      <ConfirmDialog
        open={!!toDelete}
        onClose={() => setToDelete(null)}
        title="Delete bonus?"
        message={toDelete ? `${toDelete.bonus_type} of ${inr(toDelete.amount)} for ${periodLabel(toDelete.period)} will be removed.` : undefined}
        confirmLabel="Delete"
        tone="danger"
        loading={del.isPending}
        onConfirm={() => toDelete && del.mutate(toDelete.id, { onSuccess: () => setToDelete(null) })}
      />
    </div>
  );
}

function Line({ label, value, className }: { label: string; value: string; className?: string }) {
  return (
    <div className={cn('flex items-center justify-between gap-3 py-2 text-ink-soft', className)}>
      <span>{label}</span>
      <span className="tabular-nums">{value}</span>
    </div>
  );
}

function BonusModal({ record, employeeId, onClose }: { record?: Bonus; employeeId: string | null; onClose: () => void }) {
  const types = useBonusTypes();
  const save = useSaveBonus();
  const [emp, setEmp] = useState<string | null>(record?.employee_id ?? employeeId);
  const [type, setType] = useState(record?.bonus_type ?? '');
  const [amount, setAmount] = useState(record?.amount ?? '');
  const [period, setPeriod] = useState(record?.period ?? thisMonth());
  const [taxOn, setTaxOn] = useState(record?.tax_enabled ?? true);
  const [rate, setRate] = useState(String(record?.tax_rate ?? 10));
  const [notes, setNotes] = useState(record?.notes ?? '');
  const [err, setErr] = useState<string | null>(null);

  const amountOk = isAmount(amount) && toPaise(amount) > 0;
  const rateNum = Number(rate);
  const rateOk = !taxOn || (rate.trim() !== '' && rateNum >= 0 && rateNum <= 50);
  const tax = taxOn && amountOk && rateOk ? pctOf(amount, rateNum) : '0.00';
  const net = amountOk ? fromPaise(toPaise(amount) - toPaise(tax)) : '0.00';
  const valid = !!emp && !!type && amountOk && /^\d{4}-\d{2}$/.test(period) && rateOk;

  const typeOptions = [...(types.data ?? []), ...(record && !types.data?.includes(record.bonus_type) ? [record.bonus_type] : [])].map((t) => ({ value: t, label: t }));

  return (
    <Modal
      open
      onClose={onClose}
      title={record ? 'Edit Bonus / Incentive' : 'Add Bonus / Incentive'}
      size="lg"
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            disabled={!valid}
            loading={save.isPending}
            onClick={() => {
              setErr(null);
              save.mutate(
                { id: record?.id, employee_id: emp!, bonus_type: type, amount: amount.trim(), period, tax_enabled: taxOn, tax_rate: taxOn ? rateNum : 0, notes: notes.trim() || null },
                { onSuccess: onClose, onError: (e) => setErr(apiErrorMessage(e)) },
              );
            }}
          >
            Save Bonus
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        {!employeeId && !record && (
          <Field label="Employee" required htmlFor="bonus-modal-emp">
            <EmployeeCombo id="bonus-modal-emp" value={emp} onChange={(id) => setEmp(id)} />
          </Field>
        )}
        {record && (
          <p className="text-sm text-ink-soft">
            {record.employee_name} <span className="text-ink-muted">· {record.employee_code}</span>
          </p>
        )}
        <FormGrid>
          <Field label="Bonus Type" required>
            <Select value={type} onChange={(e) => setType(e.target.value)} options={typeOptions} placeholder={types.isLoading ? 'Loading…' : 'Select type'} />
          </Field>
          <Field label="Bonus Amount (₹)" required htmlFor="bonus-amount" error={amount && !amountOk ? 'Enter an amount greater than 0' : undefined}>
            <MoneyInput id="bonus-amount" value={amount} onChange={(e) => setAmount(e.target.value)} invalid={!!amount && !amountOk} />
          </Field>
          <Field label="Payment Month" required>
            <Input type="month" value={period} onChange={(e) => setPeriod(e.target.value)} />
          </Field>
          <Field label="Tax Deduction">
            <div className="inline-flex h-9 items-center gap-3">
              <button
                type="button"
                role="switch"
                aria-label="Tax deduction"
                aria-checked={taxOn}
                onClick={() => setTaxOn((v) => !v)}
                className={cn('relative inline-flex h-6 w-11 shrink-0 rounded-full transition-colors', taxOn ? 'bg-brand-600' : 'bg-slate-300')}
              >
                <span className={cn('absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-transform', taxOn ? 'translate-x-[22px]' : 'translate-x-0.5')} />
              </button>
              <span className="text-sm text-ink-soft">{taxOn ? 'Deduct tax' : 'No tax'}</span>
            </div>
          </Field>
          {taxOn && (
            <Field label="Tax Rate (%)" required error={!rateOk ? 'Between 0 and 50' : undefined}>
              <Input type="number" min={0} max={50} step="0.01" value={rate} onChange={(e) => setRate(e.target.value)} invalid={!rateOk} />
            </Field>
          )}
          <Field label="Notes" className={taxOn ? '' : 'sm:col-span-2'}>
            <Textarea rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} />
          </Field>
        </FormGrid>

        <div className="rounded-lg border border-slate-200 bg-slate-50 p-4">
          <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-ink-muted">Summary</p>
          <Line label="Bonus Amount" value={inr(amountOk ? amount : '0')} />
          <Line label={`Tax (${taxOn && rateOk ? rateNum : 0}%)`} value={`− ${inr(tax)}`} className="text-red-700" />
          <div className="mt-1 flex items-center justify-between border-t border-slate-200 pt-2 font-semibold text-ink">
            <span>Net Bonus</span>
            <span className="tabular-nums">{inr(net)}</span>
          </div>
        </div>
        <Alert tone="blue">This net bonus is added to the selected month's net pay only. Regular monthly TDS is calculated separately.</Alert>
        {err && <Alert tone="red">{err}</Alert>}
      </div>
    </Modal>
  );
}
