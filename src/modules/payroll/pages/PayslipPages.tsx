import { useMemo, useState } from 'react';
import { Link, useLocation, useParams } from 'react-router-dom';
import { Download, FileSpreadsheet, FileText, Printer } from 'lucide-react';
import { toast } from 'sonner';
import { Alert, Badge, Button, Card, CardHeader, DescriptionList, EmptyState, Masked, PageHeader, Select } from '@/components/ui';
import { apiErrorMessage } from '@/lib/http';
import { formatDate, formatDateTime } from '@/lib/utils';
import { downloadPayslip, downloadTaxStatement, useMyPayslips, usePayslip, useTaxStatements } from '../api';
import { BreakupTable, Money, PayStatus, QueryState } from '../components/common';

async function safe(fn: () => Promise<void>) {
  try {
    await fn();
  } catch (e) {
    toast.error(apiErrorMessage(e));
  }
}

export function MyPayslips() {
  const q = useMyPayslips();
  const tax = useTaxStatements();
  const years = useMemo(() => Array.from(new Set((q.data ?? []).map((p) => p.period.slice(0, 4)))).sort().reverse(), [q.data]);
  const [year, setYear] = useState('');
  const y = year || years[0] || '';
  const list = (q.data ?? []).filter((p) => !y || p.period.startsWith(y));
  return (
    <div>
      <PageHeader title="My payslips" subtitle="Payslips appear once payroll for the month is locked. Downloads are logged." />
      <div className="grid gap-6 lg:grid-cols-3">
        <div className="lg:col-span-2">
          <Card padded={false}>
            <div className="flex items-center justify-between border-b border-slate-100 px-5 py-4">
              <h3 className="text-sm font-semibold text-ink">Payslips</h3>
              {years.length > 1 && <Select aria-label="Year" value={y} onChange={(e) => setYear(e.target.value)} options={years.map((v) => ({ value: v, label: v }))} className="w-28" />}
            </div>
            <QueryState isLoading={q.isLoading} error={q.error} onRetry={q.refetch}>
              {list.length === 0 ? (
                <EmptyState icon={FileText} title="No payslips yet" description="Your first payslip appears after the payroll run is locked." />
              ) : (
                <ul className="divide-y divide-slate-100">
                  {list.map((p) => (
                    <li key={p.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3">
                      <Link to={`/me/payslips/${p.id}`} className="min-w-0 flex-1">
                        <p className="flex items-center gap-2 font-medium text-ink hover:underline">
                          {p.period_label}
                          {p.revised && <Badge tone="purple">Revised</Badge>}
                          {p.status === 'superseded' && <PayStatus status="superseded" />}
                        </p>
                        <p className="text-xs text-ink-muted">
                          Gross <Money value={p.gross} /> · Deductions <Money value={p.deductions_total} />
                        </p>
                      </Link>
                      <div className="flex items-center gap-3">
                        <Money value={p.net} strong />
                        <Button size="icon" variant="ghost" aria-label={`Download ${p.period_label} payslip`} onClick={() => safe(() => downloadPayslip(p.id))}>
                          <Download className="h-4 w-4" />
                        </Button>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </QueryState>
          </Card>
        </div>
        <Card>
          <CardHeader title="Tax statements" subtitle="Form 16 and annual projection" />
          <QueryState isLoading={tax.isLoading} error={tax.error} onRetry={tax.refetch} rows={2}>
            {tax.data?.length ? (
              <ul className="space-y-3">
                {tax.data.map((t) => (
                  <li key={t.id} className="rounded-lg border border-slate-200 p-3">
                    <div className="flex items-center justify-between">
                      <p className="text-sm font-medium text-ink">{t.kind === 'form16' ? 'Form 16' : 'Tax projection'} · FY {t.financial_year}</p>
                      <PayStatus status={t.status} />
                    </div>
                    <dl className="mt-2 grid grid-cols-2 gap-1 text-xs">
                      <dt className="text-ink-muted">Taxable income</dt>
                      <dd className="text-right"><Money value={t.taxable_income} /></dd>
                      <dt className="text-ink-muted">Tax payable</dt>
                      <dd className="text-right"><Money value={t.tax_payable} /></dd>
                      <dt className="text-ink-muted">TDS deducted</dt>
                      <dd className="text-right"><Money value={t.tds_deducted} /></dd>
                    </dl>
                    <Button size="sm" variant="outline" className="mt-2" icon={<Download className="h-3.5 w-3.5" />} onClick={() => safe(() => downloadTaxStatement(t.id))}>
                      Download
                    </Button>
                  </li>
                ))}
              </ul>
            ) : (
              <EmptyState title="No tax statements" />
            )}
          </QueryState>
        </Card>
      </div>
    </div>
  );
}

export function PayslipDetail() {
  const { id = '' } = useParams();
  const loc = useLocation();
  const q = usePayslip(id);
  const p = q.data;
  const fromPayroll = loc.pathname.startsWith('/payroll');
  return (
    <div>
      <PageHeader
        breadcrumbs={
          fromPayroll ? (
            <Link to={p ? `/payroll/runs/${p.run_id}?tab=outputs` : '/payroll/runs'} className="hover:underline">
              Payroll run outputs
            </Link>
          ) : (
            <Link to="/me/payslips" className="hover:underline">
              My payslips
            </Link>
          )
        }
        title={p ? `Payslip · ${p.period_label}` : 'Payslip'}
        actions={
          p && (
            <>
              <Button variant="outline" icon={<FileSpreadsheet className="h-4 w-4" />} onClick={() => safe(() => downloadPayslip(p.id, 'csv'))}>
                CSV
              </Button>
              <Button icon={<Printer className="h-4 w-4" />} onClick={() => safe(() => downloadPayslip(p.id, 'html'))}>
                Printable payslip
              </Button>
            </>
          )
        }
      />
      <QueryState isLoading={q.isLoading} error={q.error} onRetry={q.refetch}>
        {p && (
          <div className="space-y-6">
            {p.status === 'superseded' && (
              <Alert tone="amber" title="Superseded">
                A correction run replaced this payslip.{' '}
                {p.superseded_by && (
                  <Link className="font-medium underline" to={`${fromPayroll ? '/payroll' : '/me'}/payslips/${p.superseded_by}`}>
                    View revised payslip
                  </Link>
                )}
              </Alert>
            )}
            {p.revised && <Alert tone="blue" title="Revised payslip">Previously paid <Money value={p.previously_paid} /> · difference paid in this run <Money value={p.net_delta} strong /></Alert>}
            <Card>
              <CardHeader title={p.facility_name} subtitle={`Generated ${formatDateTime(p.generated_at)}`} />
              <DescriptionList
                cols={3}
                items={[
                  { label: 'Employee', value: `${p.employee.name} (${p.employee.employee_code})` },
                  { label: 'Designation', value: p.designation },
                  { label: 'Department', value: p.department },
                  { label: 'PAN', value: <Masked value={p.pan_masked} /> },
                  { label: 'UAN (PF)', value: <Masked value={p.uan_masked} /> },
                  { label: 'ESI number', value: p.esi_masked ? <Masked value={p.esi_masked} /> : 'Not applicable' },
                  { label: 'Bank account', value: p.bank_masked ? <span className="inline-flex items-center gap-2"><Masked value={p.bank_masked} /> <span className="text-xs text-ink-muted">{p.bank_name}</span></span> : '—' },
                  { label: 'Payable / LOP days', value: `${p.payable_days} / ${p.lop_days} of ${p.days_in_month}` },
                  { label: 'Pay period', value: `${p.period_label} · ${p.run_type === 'regular' ? 'Regular' : 'Correction'}` },
                ]}
              />
            </Card>
            <Card>
              <BreakupTable earnings={p.earnings} deductions={p.deductions} employer={p.employer} gross={p.gross} deductionsTotal={p.deductions_total} net={p.net} />
              <p className="mt-3 text-sm italic text-ink-soft">{p.net_in_words}</p>
            </Card>
            <Card>
              <CardHeader title="Year to date" subtitle={`Financial year starting April · as of ${formatDate(`${p.period}-01`, 'MMM YYYY')}`} />
              <DescriptionList
                cols={3}
                items={[
                  { label: 'Gross', value: <Money value={p.ytd.gross} /> },
                  { label: 'Deductions', value: <Money value={p.ytd.deductions} /> },
                  { label: 'Net', value: <Money value={p.ytd.net} strong /> },
                  { label: 'TDS', value: <Money value={p.ytd.tds} /> },
                  { label: 'PF (employee)', value: <Money value={p.ytd.pf} /> },
                ]}
              />
            </Card>
          </div>
        )}
      </QueryState>
    </div>
  );
}
