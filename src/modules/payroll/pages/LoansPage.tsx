import { useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { Plus, UserMinus } from 'lucide-react';
import { Alert, Badge, Button, Card, CardHeader, ConfirmDialog, DataTable, DescriptionList, Drawer, EmptyState, Field, FilterBar, FormGrid, Input, Modal, PageHeader, SearchInput, Select, Timeline, type Column } from '@/components/ui';
import { Can } from '@/auth/guards';
import { usePermissions } from '@/auth/store';
import { employeeOptions, useEmployeeOptions } from '@/api/lookups';
import { apiErrorMessage } from '@/lib/http';
import { formatDateTime } from '@/lib/utils';
import { useCreateLoan, useLoanAction, useLoans } from '../api';
import { EmployeeCell, Money, MoneyInput, PayStatus, futurePeriods, handleFormError, moneyStr, periodLabel } from '../components/common';
import type { Loan } from '../types';

const STATUSES = ['requested', 'active', 'paused', 'closed', 'foreclosed', 'rejected'].map((s) => ({ value: s, label: s[0]!.toUpperCase() + s.slice(1) }));

export default function LoansPage() {
  const [sp, setSp] = useSearchParams();
  const nav = useNavigate();
  const [q, setQ] = useState('');
  const status = sp.get('status') ?? '';
  const employee = sp.get('employee') ?? '';
  const loans = useLoans({ status: status || undefined, employee_id: employee || undefined, q: q || undefined });
  const [selected, setSelected] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const sel = loans.data?.find((l) => l.id === selected) ?? null;

  const cols: Column<Loan>[] = [
    { key: 'no', header: 'Loan', cell: (l) => <div><p className="font-medium text-ink">{l.loan_no}</p><p className="text-xs capitalize text-ink-muted">{l.kind}</p></div> },
    { key: 'emp', header: 'Employee', cell: (l) => <EmployeeCell employee={l.employee} /> },
    { key: 'principal', header: 'Principal', align: 'right', cell: (l) => <Money value={l.principal} /> },
    { key: 'emi', header: 'EMI', align: 'right', cell: (l) => <Money value={l.emi} /> },
    { key: 'out', header: 'Outstanding', align: 'right', cell: (l) => <Money value={l.outstanding} strong /> },
    { key: 'rate', header: 'Interest', cell: (l) => (l.interest_rate === '0' ? 'Interest-free' : `${l.interest_rate}% p.a.`) },
    { key: 'start', header: 'From', cell: (l) => periodLabel(l.start_period) },
    { key: 'status', header: 'Status', cell: (l) => <PayStatus status={l.status} /> },
  ];

  return (
    <div>
      <PageHeader
        title="Loans & advances"
        subtitle="Maker-checker approval, EMI schedules and automatic recovery through payroll."
        actions={
          <>
            <Can permission="payroll.fnf">
              <Button variant="outline" icon={<UserMinus className="h-4 w-4" />} onClick={() => nav('/payroll/fnf')}>
                Full & final
              </Button>
            </Can>
            <Can permission="payroll.loans.manage">
              <Button icon={<Plus className="h-4 w-4" />} onClick={() => setCreating(true)}>
                New loan / advance
              </Button>
            </Can>
          </>
        }
      />
      <FilterBar>
        <SearchInput value={q} onChange={setQ} placeholder="Search loan or employee" className="w-64" />
        <Select options={STATUSES} placeholder="All statuses" value={status} onChange={(e) => setSp(e.target.value ? { status: e.target.value } : {})} className="w-44" aria-label="Status" />
        {employee && (
          <Button variant="ghost" size="sm" onClick={() => setSp({})}>
            Clear employee filter
          </Button>
        )}
      </FilterBar>
      <DataTable
        columns={cols}
        rows={loans.data}
        rowKey={(l) => l.id}
        loading={loans.isLoading}
        error={loans.error ? apiErrorMessage(loans.error) : null}
        onRetry={loans.refetch}
        onRowClick={(l) => setSelected(l.id)}
        empty={<EmptyState title="No loans match" />}
      />
      {sel && <LoanDrawer loan={sel} onClose={() => setSelected(null)} />}
      <NewLoanModal open={creating} onClose={() => setCreating(false)} />
    </div>
  );
}

function LoanDrawer({ loan, onClose }: { loan: Loan; onClose: () => void }) {
  const { can, user } = usePermissions();
  const act = useLoanAction();
  const [dlg, setDlg] = useState<null | 'approve' | 'reject' | 'pause' | 'foreclose' | 'revise'>(null);
  const [tenure, setTenure] = useState(String(loan.schedule.filter((r) => r.status === 'due').length || loan.tenure_months));
  const isMaker = loan.requested_by?.id === user?.employee_id;
  const run = (action: 'approve' | 'reject' | 'pause' | 'resume' | 'revise' | 'foreclose', body?: unknown) => act.mutate({ id: loan.id, action, body }, { onSuccess: () => setDlg(null) });
  return (
    <Drawer
      open
      onClose={onClose}
      width="xl"
      title={`${loan.loan_no} · ${loan.employee.name}`}
      footer={
        <div className="flex flex-wrap justify-end gap-2">
          {loan.status === 'requested' && can(['payroll.approve', 'payroll.loans.manage']) && (
            <>
              <Button variant="outline" disabled={isMaker} title={isMaker ? 'Maker-checker: you raised this request' : undefined} onClick={() => setDlg('reject')}>
                Reject
              </Button>
              <span title={isMaker ? 'Maker-checker: you raised this request — another approver must approve.' : undefined}>
                <Button variant="success" disabled={isMaker} onClick={() => setDlg('approve')}>
                  Approve
                </Button>
              </span>
            </>
          )}
          {can('payroll.loans.manage') && ['active', 'requested'].includes(loan.status) && (
            <Button variant="outline" onClick={() => setDlg('revise')}>
              Revise schedule
            </Button>
          )}
          {can('payroll.loans.manage') && loan.status === 'active' && (
            <Button variant="outline" onClick={() => setDlg('pause')}>
              Pause
            </Button>
          )}
          {can('payroll.loans.manage') && loan.status === 'paused' && (
            <Button variant="outline" loading={act.isPending} onClick={() => run('resume')}>
              Resume
            </Button>
          )}
          {can('payroll.loans.manage') && ['active', 'paused'].includes(loan.status) && (
            <Button variant="danger" onClick={() => setDlg('foreclose')}>
              Foreclose
            </Button>
          )}
        </div>
      }
    >
      <div className="space-y-5">
        <div className="flex items-center justify-between">
          <EmployeeCell employee={loan.employee} />
          <PayStatus status={loan.status} />
        </div>
        <DescriptionList
          cols={3}
          items={[
            { label: 'Type', value: <span className="capitalize">{loan.kind}</span> },
            { label: 'Purpose', value: loan.purpose },
            { label: 'Principal', value: <Money value={loan.principal} strong /> },
            { label: 'Interest', value: loan.interest_rate === '0' ? 'Interest-free' : `${loan.interest_rate}% p.a. (reducing)` },
            { label: 'EMI', value: <Money value={loan.emi} /> },
            { label: 'Outstanding', value: <Money value={loan.outstanding} strong /> },
            { label: 'Recovered', value: <Money value={loan.recovered} /> },
            { label: 'Requested by', value: loan.requested_by?.name },
            { label: 'Approved by', value: loan.approved_by ? `${loan.approved_by.name} · ${formatDateTime(loan.approved_at)}` : '—' },
          ]}
        />
        <Card padded={false}>
          <div className="px-4 pt-4">
            <CardHeader title="EMI schedule" subtitle="Recovered automatically in each locked payroll run" />
          </div>
          <div className="max-h-80 overflow-y-auto">
            <table className="w-full text-sm">
              <thead className="sticky top-0 bg-slate-50 text-xs uppercase text-ink-muted">
                <tr>
                  <th className="px-3 py-2 text-left">#</th>
                  <th className="px-3 py-2 text-left">Period</th>
                  <th className="px-3 py-2 text-right">EMI</th>
                  <th className="px-3 py-2 text-right">Principal</th>
                  <th className="px-3 py-2 text-right">Interest</th>
                  <th className="px-3 py-2 text-right">Balance</th>
                  <th className="px-3 py-2 text-left">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {loan.schedule.map((r) => (
                  <tr key={r.no}>
                    <td className="px-3 py-1.5">{r.no}</td>
                    <td className="px-3 py-1.5">{periodLabel(r.period)}</td>
                    <td className="px-3 py-1.5 text-right"><Money value={r.emi} /></td>
                    <td className="px-3 py-1.5 text-right"><Money value={r.principal} /></td>
                    <td className="px-3 py-1.5 text-right"><Money value={r.interest} /></td>
                    <td className="px-3 py-1.5 text-right"><Money value={r.balance} /></td>
                    <td className="px-3 py-1.5">
                      <PayStatus status={r.status} /> {r.run_no && <span className="text-xs text-ink-muted">{r.run_no}</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
        <div>
          <h3 className="mb-2 text-sm font-semibold text-ink">History</h3>
          <Timeline items={loan.history.map((h) => ({ id: h.id, title: h.action.replace(/_/g, ' '), meta: `${h.by_name} · ${formatDateTime(h.at)}`, body: h.comment ?? undefined }))} />
        </div>
      </div>

      <ConfirmDialog open={dlg === 'approve'} onClose={() => setDlg(null)} tone="success" title={`Approve ${loan.loan_no}?`} confirmLabel="Approve" loading={act.isPending} message={`EMI of ₹${loan.emi} will be recovered from ${periodLabel(loan.schedule[0]?.period ?? loan.start_period)} payroll. Raised by ${loan.requested_by?.name}.`} onConfirm={() => run('approve')} />
      <ConfirmDialog open={dlg === 'reject'} onClose={() => setDlg(null)} tone="danger" requireReason title={`Reject ${loan.loan_no}`} confirmLabel="Reject" loading={act.isPending} onConfirm={(reason) => run('reject', { reason })} />
      <ConfirmDialog open={dlg === 'pause'} onClose={() => setDlg(null)} requireReason title="Pause recovery" message="Due instalments are skipped until resumed; the schedule is then revised." confirmLabel="Pause" loading={act.isPending} onConfirm={(reason) => run('pause', { reason })} />
      <ConfirmDialog
        open={dlg === 'foreclose'}
        onClose={() => setDlg(null)}
        tone="danger"
        requireReason
        reasonLabel="Settlement details"
        title={`Foreclose ${loan.loan_no}`}
        message={<span>Outstanding <Money value={loan.outstanding} strong /> is treated as settled; remaining instalments are cancelled.</span>}
        confirmLabel="Foreclose"
        loading={act.isPending}
        onConfirm={(reason) => run('foreclose', { reason })}
      />
      <Modal
        open={dlg === 'revise'}
        onClose={() => setDlg(null)}
        size="sm"
        title="Revise schedule"
        description="Recovered instalments are kept; the outstanding principal is re-spread from the next open period."
        footer={
          <>
            <Button variant="outline" onClick={() => setDlg(null)}>
              Cancel
            </Button>
            <Button loading={act.isPending} disabled={!(Number(tenure) >= 1 && Number(tenure) <= 60)} onClick={() => run('revise', { tenure_months: Number(tenure) })}>
              Revise
            </Button>
          </>
        }
      >
        <Field label="Remaining instalments" required hint="1–60 months">
          <Input type="number" min={1} max={60} value={tenure} onChange={(e) => setTenure(e.target.value)} />
        </Field>
      </Modal>
    </Drawer>
  );
}

const loanSchema = z.object({
  employee_id: z.string().min(1, 'Choose an employee'),
  kind: z.enum(['loan', 'advance']),
  purpose: z.string().trim().min(3, 'Purpose is required'),
  principal: moneyStr,
  interest_rate: z.string().trim().regex(/^\d{1,2}(\.\d{1,2})?$/, 'Annual rate, e.g. 0 or 8.5'),
  tenure_months: z.coerce.number().int().min(1, 'At least 1').max(60, 'At most 60'),
  start_period: z.string().min(1, 'Choose a period'),
});
type LoanForm = z.infer<typeof loanSchema>;

function NewLoanModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [search, setSearch] = useState('');
  const emps = useEmployeeOptions({ q: search || undefined, status: 'active' });
  const create = useCreateLoan();
  const future = futurePeriods(8);
  const { register, handleSubmit, formState, setError, reset } = useForm<LoanForm>({ resolver: zodResolver(loanSchema), defaultValues: { kind: 'loan', interest_rate: '0', tenure_months: 12, start_period: future[0]?.value } });
  const e = formState.errors;
  const close = () => {
    reset();
    onClose();
  };
  return (
    <Modal
      open={open}
      onClose={close}
      title="New loan / advance"
      description="Created as a request; an approver other than you must approve before recovery starts."
      size="lg"
      footer={
        <>
          <Button variant="outline" onClick={close}>
            Cancel
          </Button>
          <Button loading={create.isPending} onClick={handleSubmit((v) => create.mutate(v, { onSuccess: close, onError: (err) => handleFormError(err, setError) }))}>
            Create request
          </Button>
        </>
      }
    >
      <FormGrid>
        <Field label="Find employee">
          <SearchInput value={search} onChange={setSearch} placeholder="Type a name or code" />
        </Field>
        <Field label="Employee" required error={e.employee_id?.message}>
          <Select placeholder="Select employee" options={employeeOptions(emps.data)} {...register('employee_id')} />
        </Field>
        <Field label="Type" required>
          <Select options={[{ value: 'loan', label: 'Loan' }, { value: 'advance', label: 'Salary advance' }]} {...register('kind')} />
        </Field>
        <Field label="Purpose" required error={e.purpose?.message}>
          <Input {...register('purpose')} />
        </Field>
        <Field label="Principal" required error={e.principal?.message}>
          <MoneyInput {...register('principal')} />
        </Field>
        <Field label="Interest rate (% p.a.)" required error={e.interest_rate?.message} hint="Policy placeholder — confirm with Finance">
          <Input {...register('interest_rate')} />
        </Field>
        <Field label="Instalments (months)" required error={e.tenure_months?.message}>
          <Input type="number" min={1} max={60} {...register('tenure_months')} />
        </Field>
        <Field label="First recovery period" required error={e.start_period?.message}>
          <Select options={future} {...register('start_period')} />
        </Field>
      </FormGrid>
      <Alert tone="blue" className="mt-4">
        If net pay would go negative in a month, the EMI is deferred and flagged as a payroll exception (never recovered into negative net). <Badge tone="amber">EMI cap vs net floor — confirm policy</Badge>
      </Alert>
    </Modal>
  );
}
