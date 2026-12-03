import { Link, useNavigate } from 'react-router-dom';
import { Bar, BarChart, CartesianGrid, Legend, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { AlertTriangle, ArrowRight, Banknote, Building2, Landmark, Plane, Plus, Receipt, ShieldAlert, Users, Wallet, UserMinus, HandCoins } from 'lucide-react';
import { Alert, Button, Card, CardHeader, EmptyState, PageHeader, ProgressBar, StatCard } from '@/components/ui';
import { Can } from '@/auth/guards';
import { usePermissions } from '@/auth/store';
import { formatDateTime, formatMoney } from '@/lib/utils';
import { useDashboard } from '../api';
import { Money, PayStatus, QueryState } from '../components/common';
import { RunStepper } from '../components/RunStepper';

const compact = (v: number) => new Intl.NumberFormat('en-IN', { notation: 'compact', maximumFractionDigits: 1 }).format(v);

export default function PayrollDashboard() {
  const q = useDashboard();
  const nav = useNavigate();
  const { can } = usePermissions();
  const d = q.data;
  const run = d?.current_run;
  const t = run?.totals;
  const v = d?.variance;
  const pct = (p?: string) => (p ? `${p.startsWith('-') ? '' : '+'}${p}%` : '');

  return (
    <div>
      <PageHeader
        title="Payroll"
        subtitle="Current cycle, cost and everything waiting on Payroll & Finance."
        actions={
          <>
            <Button variant="outline" onClick={() => nav('/payroll/runs')}>
              All runs
            </Button>
            <Can permission="payroll.run">
              <Button icon={<Plus className="h-4 w-4" />} onClick={() => nav('/payroll/runs?new=1')}>
                New run
              </Button>
            </Can>
          </>
        }
      />
      <QueryState isLoading={q.isLoading} error={q.error} onRetry={q.refetch}>
        {d && (
          <div className="space-y-6">
            {d.statutory_unconfirmed > 0 && (
              <Alert tone="amber" title={`${d.statutory_unconfirmed} statutory configuration(s) awaiting Finance confirmation`}>
                Rates are parameterised, not assumed. <Link className="font-medium underline" to="/payroll/statutory">Review statutory settings</Link>
              </Alert>
            )}

            <Card>
              {run ? (
                <>
                  <CardHeader
                    title={
                      <span className="flex flex-wrap items-center gap-2">
                        Current cycle · {run.period_label} <PayStatus status={run.status} />
                      </span>
                    }
                    subtitle={`${run.run_no} · ${run.facility_scope_name} · inputs locked ${formatDateTime(run.inputs_locked_at)}`}
                    actions={
                      <Button variant="outline" size="sm" icon={<ArrowRight className="h-3.5 w-3.5" />} onClick={() => nav(`/payroll/runs/${run.id}`)}>
                        Open run
                      </Button>
                    }
                  />
                  <RunStepper run={run} />
                  {run.status === 'computing' && (
                    <div className="mt-4 max-w-md">
                      <ProgressBar value={run.progress} label="Compute progress" />
                      <p className="mt-1 text-xs text-ink-muted">Computing… {run.progress}%</p>
                    </div>
                  )}
                  {run.exceptions_open > 0 && (
                    <Alert tone="red" className="mt-4" title={`${run.exceptions_open} exception(s) open`}>
                      Approval is blocked until blocking exceptions are resolved.{' '}
                      <Link className="font-medium underline" to={`/payroll/runs/${run.id}?tab=exceptions`}>
                        Review exceptions
                      </Link>
                    </Alert>
                  )}
                  <p className="mt-4 text-xs text-ink-muted">
                    Maker: {run.maker?.name ?? '—'} {run.checker && <>· Approved by {run.checker.name}</>}
                  </p>
                </>
              ) : (
                <EmptyState title="No payroll run yet" description="Create the first run for a pay period." action={can('payroll.run') ? <Button onClick={() => nav('/payroll/runs?new=1')}>Create run</Button> : undefined} />
              )}
            </Card>

            {t && (
              <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
                <StatCard label="Gross pay" value={formatMoney(t.gross)} icon={Wallet} hint={v ? `${pct(v.gross_pct)} vs ${d.previous_run?.period_label}` : undefined} />
                <StatCard label="Net pay" value={formatMoney(t.net)} icon={Banknote} tone="green" hint={v ? `${pct(v.net_pct)} vs ${d.previous_run?.period_label}` : undefined} />
                <StatCard label="Employer cost" value={formatMoney(t.employer_cost)} icon={Building2} tone="purple" hint="Gross + employer PF/ESI/LWF" />
                <StatCard label="Headcount" value={t.headcount} icon={Users} tone="gray" hint={v ? `${v.headcount_delta >= 0 ? '+' : ''}${v.headcount_delta} vs ${d.previous_run?.period_label}` : undefined} />
              </div>
            )}

            <div>
              <h2 className="mb-3 text-sm font-semibold text-ink">Waiting on Payroll & Finance</h2>
              <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
                <StatCard label="Run exceptions" value={d.pending.exceptions} icon={ShieldAlert} tone={d.pending.exceptions ? 'red' : 'gray'} onClick={run ? () => nav(`/payroll/runs/${run.id}?tab=exceptions`) : undefined} />
                {can('reimbursement.review') && <StatCard label="Claims to review" value={d.pending.reimbursements_review} icon={Receipt} tone="amber" onClick={() => nav('/payroll/reimbursements')} />}
                {can('reimbursement.pay') && (
                  <StatCard label="Claims ready to pay" value={d.pending.reimbursements_payable} hint={<Money value={d.pending.reimbursements_payable_amount} />} icon={HandCoins} tone="blue" onClick={() => nav('/payroll/reimbursements?queue=payable')} />
                )}
                {can('travel.settle') && <StatCard label="Travel settlements" value={d.pending.travel_settlement} icon={Plane} tone="amber" onClick={() => nav('/payroll/travel')} />}
                {can(['payroll.bank.view', 'payroll.bank.verify']) && <StatCard label="Bank verifications" value={d.pending.bank_verifications} icon={Landmark} tone="amber" onClick={() => nav('/payroll/bank-verification')} />}
                {can(['payroll.loans.manage', 'payroll.approve']) && <StatCard label="Loan requests" value={d.pending.loan_requests} icon={Wallet} tone="amber" onClick={() => nav('/payroll/loans?status=requested')} />}
                {can('payroll.fnf') && <StatCard label="F&F settlements open" value={d.pending.fnf_pending} icon={UserMinus} tone="gray" onClick={() => nav('/payroll/fnf')} />}
              </div>
            </div>

            <div className="grid gap-6 xl:grid-cols-2">
              <Card>
                <CardHeader title="Gross vs net — last 6 cycles" subtitle="Server totals; earlier months from payroll history" />
                {d.trend.length ? (
                  <div className="h-64">
                    <ResponsiveContainer width="100%" height="100%">
                      <LineChart data={d.trend.map((x) => ({ name: x.period_label, Gross: Number(x.gross), Net: Number(x.net) }))} margin={{ left: 8, right: 8, top: 8 }}>
                        <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                        <XAxis dataKey="name" tick={{ fontSize: 12 }} />
                        <YAxis tickFormatter={compact} tick={{ fontSize: 12 }} width={56} />
                        <Tooltip formatter={(val: number) => formatMoney(val)} />
                        <Legend />
                        <Line type="monotone" dataKey="Gross" stroke="#2563eb" strokeWidth={2} dot={{ r: 3 }} />
                        <Line type="monotone" dataKey="Net" stroke="#059669" strokeWidth={2} dot={{ r: 3 }} strokeDasharray="5 3" />
                      </LineChart>
                    </ResponsiveContainer>
                  </div>
                ) : (
                  <EmptyState title="No history yet" />
                )}
              </Card>
              <Card>
                <CardHeader title={`Cost by department · ${run?.period_label ?? ''}`} subtitle="Employer cost (gross + contributions)" actions={<Link className="text-xs font-medium text-brand-700 hover:underline" to="/payroll/reports?key=cost-by-department">Full report</Link>} />
                {d.cost_by_department.length ? (
                  <div className="h-64">
                    <ResponsiveContainer width="100%" height="100%">
                      <BarChart data={d.cost_by_department.map((x) => ({ name: x.department, Cost: Number(x.employer_cost) }))} layout="vertical" margin={{ left: 8, right: 16 }}>
                        <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" horizontal={false} />
                        <XAxis type="number" tickFormatter={compact} tick={{ fontSize: 12 }} />
                        <YAxis type="category" dataKey="name" width={150} tick={{ fontSize: 11 }} />
                        <Tooltip formatter={(val: number) => formatMoney(val)} />
                        <Bar dataKey="Cost" fill="#2563eb" radius={[0, 4, 4, 0]} />
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                ) : (
                  <EmptyState icon={AlertTriangle} title="No computed totals yet" />
                )}
              </Card>
            </div>
          </div>
        )}
      </QueryState>
    </div>
  );
}
