import { useEffect, useState, type ReactNode } from 'react';
import { Link, useParams } from 'react-router-dom';
import { AlertTriangle, Check, CheckCircle2, RefreshCw } from 'lucide-react';
import { Alert, Badge, Button, Card, ErrorState, Input, Skeleton } from '@/components/ui';
import { apiErrorMessage } from '@/lib/http';
import { cn, formatDate, formatDateTime } from '@/lib/utils';
import { useRecalculate, useRunProcess, useSetLop, useSubmitRun, type ProcessEmployee, type RunProcess } from '../batches';
import { Money } from '../components/common';

const STEPS = [
  { title: 'Compensation', done: 'Reviewed employee compensation information', todo: "Review employees' compensation information" },
  { title: 'Time & Attendance', done: 'Reviewed attendance, missing days and overtime', todo: "Review employees' attendance, missing days and overtime" },
  { title: 'IT Declarations', done: 'Reviewed employee IT declarations information', todo: "Review employees' IT declarations" },
  { title: 'Review', done: 'Reviewed employee information', todo: "Review employees' missing / invalid information" },
  { title: 'Submit', done: 'Submitted for approval', todo: 'Process payroll' },
];

const STAGE: Record<string, { label: string; tone: 'gray' | 'blue' | 'green' | 'amber' | 'red' }> = {
  created: { label: 'Draft', tone: 'gray' },
  compute_failed: { label: 'Needs fixing', tone: 'red' },
  returned: { label: 'Sent back by Finance', tone: 'amber' },
  computed: { label: 'In progress', tone: 'blue' },
  approved: { label: 'Approved', tone: 'green' },
  locked: { label: 'Locked', tone: 'green' },
  disbursed: { label: 'Paid', tone: 'green' },
};

/** Step-by-step payroll for one batch and one pay period. */
export default function RunProcessPage() {
  const { id = '' } = useParams();
  const q = useRunProcess(id);
  const [step, setStep] = useState<number | null>(null);
  const d = q.data;
  useEffect(() => {
    if (d && step === null) setStep(d.submitted_at || !d.editable ? 4 : 0);
  }, [d, step]);

  if (q.isLoading || step === null) return q.error ? <ErrorState message={apiErrorMessage(q.error)} onRetry={q.refetch} /> : <Skeleton className="h-96 w-full" />;
  if (!d) return <ErrorState message={apiErrorMessage(q.error)} onRetry={q.refetch} />;
  const stage = d.submitted_at && d.status === 'computed' ? { label: 'Waiting for Finance approval', tone: 'amber' as const } : STAGE[d.status] ?? { label: d.status, tone: 'gray' as const };
  const reached = d.submitted_at || !d.editable ? 4 : step;

  return (
    <div>
      <Card className="mb-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h1 className="text-xl font-semibold text-emerald-700">Payroll process ({d.period_label})</h1>
            <p className="mt-1 text-sm text-ink-muted">
              {d.batch.name} · {d.run.run_no}
            </p>
          </div>
          <Badge tone={stage.tone}>{stage.label}</Badge>
        </div>
        <ol className="mt-5 grid grid-cols-2 gap-2 sm:grid-cols-5">
          {STEPS.map((s, i) => {
            const done = i < step || (i === 4 && !!d.submitted_at);
            const active = i === step;
            return (
              <li key={s.title}>
                <button
                  type="button"
                  onClick={() => setStep(i)}
                  disabled={i > Math.max(reached, step)}
                  className={cn(
                    'flex h-full w-full flex-col items-center gap-1 border-b-2 px-2 pb-3 pt-2 text-center disabled:cursor-not-allowed',
                    done ? 'border-emerald-500 bg-emerald-50/70' : active ? 'border-emerald-500' : 'border-slate-200',
                  )}
                  aria-current={active ? 'step' : undefined}
                >
                  <span className={cn('flex h-9 w-9 items-center justify-center rounded-full text-sm font-semibold', done || active ? 'bg-emerald-500 text-white' : 'bg-slate-200 text-slate-500')}>
                    {done ? <Check className="h-5 w-5" aria-hidden /> : i + 1}
                  </span>
                  <span className={cn('text-sm font-medium', done || active ? 'text-emerald-700' : 'text-ink-muted')}>{s.title}</span>
                  <span className="hidden text-xs text-ink-muted md:block">{done ? s.done : s.todo}</span>
                </button>
              </li>
            );
          })}
        </ol>
      </Card>

      {d.status === 'returned' && <Alert tone="amber" className="mb-4" title="Finance sent this payroll back">{d.run.return_reason ?? 'Fix the problems and submit again.'}</Alert>}
      {step === 0 && <Compensation d={d} next={() => setStep(1)} />}
      {step === 1 && <Attendance d={d} next={() => setStep(2)} />}
      {step === 2 && <TaxStep d={d} next={() => setStep(3)} />}
      {step === 3 && <Review d={d} next={() => setStep(4)} />}
      {step === 4 && <Submit d={d} />}
    </div>
  );
}

function Section({ title, actions, children, footer }: { title: string; actions?: ReactNode; children: ReactNode; footer?: ReactNode }) {
  return (
    <Card>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-lg font-semibold text-ink">{title}</h2>
        {actions}
      </div>
      {children}
      {footer && <div className="mt-5 flex justify-end">{footer}</div>}
    </Card>
  );
}

function Table({ head, children }: { head: ReactNode[]; children: ReactNode }) {
  return (
    <div className="overflow-x-auto">
      <table className="min-w-full text-sm">
        <thead className="bg-slate-50 text-left text-xs uppercase tracking-wide text-ink-muted">
          <tr>
            {head.map((h, i) => (
              <th key={i} scope="col" className={cn('whitespace-nowrap px-3 py-3 font-medium', i > 2 && 'text-right')}>
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100">{children}</tbody>
      </table>
    </div>
  );
}

const td = (right = false) => cn('whitespace-nowrap px-3 py-3', right && 'text-right tabular-nums');

function Name({ e }: { e: ProcessEmployee }) {
  const bad = e.exceptions.some((x) => x.blocking);
  return (
    <span className="inline-flex items-center gap-1.5 font-medium text-brand-700">
      {e.employee?.name}
      {bad ? <AlertTriangle className="h-4 w-4 text-red-600" aria-label="Has a problem" /> : <Check className="h-4 w-4 text-emerald-600" aria-label="Ready" />}
    </span>
  );
}

function Continue({ onClick, disabled }: { onClick: () => void; disabled?: boolean }) {
  return (
    <Button onClick={onClick} disabled={disabled}>
      Continue
    </Button>
  );
}

function Compensation({ d, next }: { d: RunProcess; next: () => void }) {
  return (
    <Section title="Compensation" footer={<Continue onClick={next} />}>
      <Table head={['Employee name', 'Batch name', 'Employee ID', 'Effective period', 'CTC (yearly)', 'Gross (monthly)', 'Basic (monthly)']}>
        {d.employees.map((e) => (
          <tr key={e.employee_id}>
            <td className={td()}>
              <Name e={e} />
            </td>
            <td className={td()}>{d.batch.name}</td>
            <td className={td()}>{e.employee?.employee_code}</td>
            <td className={td(true)}>{e.salary_effective_from ? `From ${formatDate(e.salary_effective_from)}` : '—'}</td>
            <td className={td(true)}><Money value={e.ctc_annual} /></td>
            <td className={td(true)}><Money value={e.monthly_gross} /></td>
            <td className={td(true)}><Money value={e.monthly_basic} /></td>
          </tr>
        ))}
      </Table>
      {!d.employees.length && <p className="py-6 text-center text-sm text-ink-muted">Nobody in this batch can be paid yet.</p>}
      {d.skipped.length > 0 && (
        <Alert tone="amber" className="mt-4" title={`${d.skipped.length} employee(s) left out of this payroll`}>
          <ul className="mt-1 space-y-1">
            {d.skipped.map((s) => (
              <li key={s.employee_id}>
                <strong>{s.employee?.name}</strong>: {s.message}
                {s.code === 'NO_SALARY' && (
                  <>
                    {' '}
                    <Link to={`/payroll/employees/${s.employee_id}/salary`} className="underline">
                      Set salary
                    </Link>
                  </>
                )}
              </li>
            ))}
          </ul>
          <p className="mt-2 text-xs">After fixing, press Refresh on the Time & Attendance step.</p>
        </Alert>
      )}
    </Section>
  );
}

function LopRow({ e, d }: { e: ProcessEmployee; d: RunProcess }) {
  const save = useSetLop(d.run.id);
  const [days, setDays] = useState(String(Number(e.lop_days)));
  useEffect(() => setDays(String(Number(e.lop_days))), [e.lop_days]);
  const changed = days !== String(Number(e.lop_days));
  const n = Number(days);
  const valid = days.trim() !== '' && !Number.isNaN(n) && n >= 0 && n <= Number(e.period_days || 31) && Math.round(n * 2) === n * 2;
  return (
    <tr>
      <td className={td()}>
        <span className="font-medium text-brand-700">{e.employee?.name}</span>
        {e.lop_changed && <p className="text-xs text-ink-muted">Attendance showed {Number(e.lop_days_attendance)} day(s){e.lop_reason ? ` · ${e.lop_reason}` : ''}</p>}
      </td>
      <td className={td()}>
        <div className="flex items-center gap-2">
          <div className="flex items-stretch overflow-hidden rounded-lg border border-slate-300">
            <Input
              aria-label={`Loss of pay days for ${e.employee?.name}`}
              className="w-20 rounded-none border-0 focus:ring-0"
              inputMode="decimal"
              value={days}
              disabled={!d.editable}
              invalid={!valid}
              onChange={(ev) => setDays(ev.target.value)}
            />
            <span className="flex items-center bg-slate-100 px-3 text-xs text-ink-muted">Days</span>
          </div>
          {changed && d.editable && (
            <Button size="sm" disabled={!valid} loading={save.isPending} onClick={() => save.mutate({ employee_id: e.employee_id, lop_days: days, reason: 'Changed on the payroll screen' })}>
              Save
            </Button>
          )}
        </div>
        {!valid && <p className="mt-1 text-xs text-red-600">Use whole or half days, up to {Number(e.period_days)}.</p>}
      </td>
      <td className={td()}>
        <div className="inline-flex items-stretch overflow-hidden rounded-lg border border-slate-200 bg-slate-50 text-ink-muted">
          <span className="border-r border-slate-200 px-3 py-2">₹</span>
          <span className="px-3 py-2 tabular-nums">{Number(e.lop_amount).toFixed(2)}</span>
        </div>
      </td>
    </tr>
  );
}

function Attendance({ d, next }: { d: RunProcess; next: () => void }) {
  const recalc = useRecalculate(d.run.id);
  return (
    <Section
      title="Time & Attendance"
      actions={
        d.editable && (
          <Button variant="outline" icon={<RefreshCw className="h-4 w-4" />} loading={recalc.isPending} onClick={() => recalc.mutate()}>
            Refresh
          </Button>
        )
      }
      footer={<Continue onClick={next} />}
    >
      <p className="mb-3 text-sm text-ink-muted">Loss of pay (LOP) days come from attendance and unpaid leave. Change the number if needed and press Save; the salary is recalculated at once.</p>
      <Table head={['Employee name', 'LOP days', 'LOP amount']}>
        {d.employees.map((e) => (
          <LopRow key={e.employee_id} e={e} d={d} />
        ))}
      </Table>
    </Section>
  );
}

function TaxStep({ d, next }: { d: RunProcess; next: () => void }) {
  return (
    <Section title="IT Declarations" footer={<Continue onClick={next} />}>
      <Table head={['Employee name', 'Tax regime', 'Declaration', 'Exemptions', 'Yearly taxable income', 'Yearly tax', 'Tax paid so far', 'TDS this month']}>
        {d.employees.map((e) => (
          <tr key={e.employee_id}>
            <td className={td()}><span className="font-medium text-brand-700">{e.employee?.name}</span></td>
            <td className={td()}>{e.tax.regime === 'old' ? 'Old regime' : e.tax.regime === 'new' ? 'New regime' : e.tax.regime}</td>
            <td className={td()}>{e.tax.declared ? <Badge tone="green">Declared</Badge> : <Badge tone="gray">Not declared</Badge>}</td>
            <td className={td(true)}><Money value={e.tax.exemptions} /></td>
            <td className={td(true)}><Money value={e.tax.projected_income} /></td>
            <td className={td(true)}><Money value={e.tax.annual_tax} /></td>
            <td className={td(true)}><Money value={e.tax.tds_paid_so_far} /></td>
            <td className={td(true)}><Money value={e.income_tax} strong /></td>
          </tr>
        ))}
      </Table>
      <p className="mt-3 text-xs text-ink-muted">Employees who have not declared are taxed under the company's default regime. They can declare in My Workspace before the next run.</p>
    </Section>
  );
}

function Review({ d, next }: { d: RunProcess; next: () => void }) {
  const recalc = useRecalculate(d.run.id);
  const blocking = d.review.filter((x) => x.blocking);
  const notes = d.review.filter((x) => !x.blocking);
  return (
    <Section
      title="Review"
      actions={
        d.editable && (
          <Button variant="outline" icon={<RefreshCw className="h-4 w-4" />} loading={recalc.isPending} onClick={() => recalc.mutate()}>
            Recalculate
          </Button>
        )
      }
      footer={<Continue onClick={next} />}
    >
      {d.compute_error && <Alert tone="red" className="mb-3" title="The salary could not be calculated">{d.compute_error}</Alert>}
      {recalc.error && <Alert tone="red" className="mb-3">{apiErrorMessage(recalc.error)}</Alert>}
      {!d.review.length && !d.compute_error && (
        <p className="flex items-center gap-2 text-sm text-emerald-700">
          <CheckCircle2 className="h-5 w-5" aria-hidden /> No missing or invalid information.
        </p>
      )}
      {blocking.length > 0 && (
        <Alert tone="red" className="mb-3" title={`${blocking.length} problem(s) must be fixed before submitting`}>
          <ul className="mt-1 list-disc space-y-1 pl-5">
            {blocking.map((x, i) => (
              <li key={i}>
                {x.employee && <strong>{x.employee.name}: </strong>}
                {x.message}
              </li>
            ))}
          </ul>
        </Alert>
      )}
      {notes.length > 0 && (
        <Alert tone="amber" title={`${notes.length} note(s) to check`}>
          <ul className="mt-1 list-disc space-y-1 pl-5">
            {notes.map((x, i) => (
              <li key={i}>
                {x.employee && <strong>{x.employee.name}: </strong>}
                {x.message}
              </li>
            ))}
          </ul>
        </Alert>
      )}
    </Section>
  );
}

function Rows({ rows }: { rows: [string, ReactNode][] }) {
  return (
    <dl className="space-y-2.5 text-sm">
      {rows.map(([k, v]) => (
        <div key={k} className="flex items-center justify-between gap-4">
          <dt className="text-ink-soft">{k}:</dt>
          <dd className="text-right tabular-nums text-ink">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

function Box({ title, children, className }: { title: string; children: ReactNode; className?: string }) {
  return (
    <Card className={className}>
      <h3 className="mb-3 text-base font-semibold text-ink">{title}</h3>
      {children}
    </Card>
  );
}

function Submit({ d }: { d: RunProcess }) {
  const submit = useSubmitRun(d.run.id);
  const s = d.summary;
  const can = d.editable && d.status === 'computed' && !d.submitted_at && d.blocking === 0 && s.payroll.employee_count > 0;
  return (
    <div className="space-y-4">
      <Card>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-base text-ink">Pay period: {d.period_label}</p>
          {!d.submitted_at && d.editable ? (
            <Button disabled={!can} loading={submit.isPending} onClick={() => submit.mutate()}>
              Submit for process
            </Button>
          ) : (
            <Link to={`/payroll/runs/${d.run.id}`} className="text-sm font-medium text-brand-700 underline">
              Open approval, payslips and bank file
            </Link>
          )}
        </div>
        {d.blocking > 0 && !d.submitted_at && <Alert tone="red" className="mt-3">Fix the problems on the Review step first.</Alert>}
        {d.status !== 'computed' && d.editable && <Alert tone="amber" className="mt-3">Press Recalculate on the Review step first.</Alert>}
        {d.submitted_at && d.status === 'computed' && (
          <Alert tone="blue" className="mt-3" title="Waiting for Finance approval">
            Submitted on {formatDateTime(d.submitted_at)}. A Finance Approver approves and locks it; then payslips are published.
          </Alert>
        )}
        {submit.error && <Alert tone="red" className="mt-3">{apiErrorMessage(submit.error)}</Alert>}
      </Card>

      <div className="grid gap-4 lg:grid-cols-3">
        <Box title="Payroll Summary">
          <Rows rows={[['Payroll type', s.payroll.type], ['Batch', s.payroll.batch], ['Employee count', s.payroll.employee_count], ['Gross', <Money key="g" value={s.payroll.gross} />], ['Net amount', <Money key="n" value={s.payroll.net} />], ['Loss of pay', <Money key="l" value={s.payroll.lop} />]]} />
        </Box>
        <Box title="TDS Summary">
          <Rows rows={[['Income tax', <Money key="a" value={s.tds.income_tax} />], ['Surcharge', <Money key="b" value={s.tds.surcharge} />], ['Cess', <Money key="c" value={s.tds.cess} />], ['Total TDS', <Money key="d" value={s.tds.total} />], ['Total TDS rounded', <Money key="e" value={s.tds.total_rounded} />], ['Employees (count)', s.tds.employee_count]]} />
        </Box>
        <Box title="PF Summary">
          <Rows rows={[['Employee contribution (EE)', <Money key="a" value={s.pf.employee} />], ['Employer contribution (ER)', <Money key="b" value={s.pf.employer} />], ['Total PF', <Money key="c" value={s.pf.total} />], ['Total PF rounded', <Money key="d" value={s.pf.total_rounded} />], ['Employees (count)', s.pf.employee_count]]} />
        </Box>
        <Box title="ESI / Prof. Tax Summary" className="lg:col-span-2">
          <Rows rows={[['ESI employee contribution', <Money key="a" value={s.esi.employee} />], ['ESI employer contribution', <Money key="b" value={s.esi.employer} />], ['Total ESI', <Money key="c" value={s.esi.total} />], ['Total ESI rounded', <Money key="d" value={s.esi.total_rounded} />], ['ESI employees (count)', s.esi.employee_count], ['Profession tax', <Money key="e" value={s.esi.professional_tax} />]]} />
        </Box>
        <Box title="Activity">
          <Rows rows={[['Started on', formatDate(s.activity.started_on, 'DD-MM-YYYY')], ['Started by', s.activity.started_by ?? '—'], ['Submitted by', s.activity.submitted_by ?? '—'], ['Approved by', s.activity.approved_by ?? '—']]} />
        </Box>
      </div>

      <Card padded={false}>
        <Table head={['Employee name', 'Employee ID', 'Gross (₹)', 'Basic (₹)', 'Allowances (₹)', 'Bonus (₹)', 'Deductions (₹)', 'Loss of pay (₹)', 'Income tax (₹)', 'Net amount (₹)']}>
          {d.employees.map((e) => (
            <tr key={e.employee_id}>
              <td className={td()}>{e.employee?.name}</td>
              <td className={td()}>{e.employee?.employee_code}</td>
              <td className={td(true)}><Money value={e.gross} /></td>
              <td className={td(true)}><Money value={e.basic} /></td>
              <td className={td(true)}><Money value={e.allowances} /></td>
              <td className={td(true)}><Money value={e.bonus} /></td>
              <td className={td(true)}><Money value={e.deductions} /></td>
              <td className={td(true)}><Money value={e.lop_amount} /></td>
              <td className={td(true)}><Money value={e.income_tax} /></td>
              <td className={td(true)}><Money value={e.net} strong /></td>
            </tr>
          ))}
        </Table>
      </Card>
    </div>
  );
}
