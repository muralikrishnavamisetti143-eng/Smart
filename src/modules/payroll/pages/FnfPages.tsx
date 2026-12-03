import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { Calculator, ShieldCheck, Banknote } from 'lucide-react';
import { Alert, Button, Card, CardHeader, ConfirmDialog, DataTable, DescriptionList, EmptyState, Field, Input, Modal, PageHeader, type Column } from '@/components/ui';
import { usePermissions } from '@/auth/store';
import { apiErrorMessage } from '@/lib/http';
import { formatDate, formatDateTime } from '@/lib/utils';
import { useFnf, useFnfAction, useFnfList } from '../api';
import { EmployeeCell, Money, PayStatus, QueryState } from '../components/common';
import type { FnfSettlement } from '../types';

export function FnfList() {
  const q = useFnfList();
  const nav = useNavigate();
  const cols: Column<FnfSettlement>[] = [
    { key: 'emp', header: 'Employee', cell: (f) => <EmployeeCell employee={f.employee} /> },
    { key: 'status', header: 'Employment', cell: (f) => <PayStatus status={f.employee.status === 'notice' ? 'on_notice' : f.employee.status} /> },
    { key: 'lwd', header: 'Last working day', cell: (f) => formatDate(f.last_working_day || null) },
    { key: 'dues', header: 'Dues', align: 'right', cell: (f) => <Money value={f.total_dues} /> },
    { key: 'rec', header: 'Recoveries', align: 'right', cell: (f) => <Money value={f.total_recoveries} /> },
    { key: 'net', header: 'Net payable', align: 'right', cell: (f) => <Money value={f.net_payable} strong /> },
    { key: 'st', header: 'Settlement', cell: (f) => <PayStatus status={f.status} /> },
  ];
  return (
    <div>
      <PageHeader
        breadcrumbs={
          <Link to="/payroll/loans" className="hover:underline">
            Loans & advances
          </Link>
        }
        title="Full & final settlements"
        subtitle="Leave encashment, gratuity, pending reimbursements, loan and notice recoveries — computed by payroll, maker-checker approved."
      />
      <DataTable columns={cols} rows={q.data} rowKey={(f) => f.employee.id} loading={q.isLoading} error={q.error ? apiErrorMessage(q.error) : null} onRetry={q.refetch} onRowClick={(f) => nav(`/payroll/fnf/${f.employee.id}`)} empty={<EmptyState title="No separations pending settlement" description="Employees serving notice or separated appear here." />} />
    </div>
  );
}

export function FnfDetail() {
  const { employeeId = '' } = useParams();
  const q = useFnf(employeeId);
  const act = useFnfAction(employeeId);
  const { can, user } = usePermissions();
  const [computeOpen, setComputeOpen] = useState(false);
  const [lwd, setLwd] = useState('');
  const [approveOpen, setApproveOpen] = useState(false);
  const [payOpen, setPayOpen] = useState(false);
  const [refNo, setRefNo] = useState('');
  const f = q.data;
  const isMaker = f?.computed_by?.id === user?.employee_id;

  return (
    <div>
      <PageHeader
        breadcrumbs={
          <Link to="/payroll/fnf" className="hover:underline">
            Full & final settlements
          </Link>
        }
        title="Settlement statement"
        actions={
          f && (
            <>
              {can('payroll.fnf') && ['not_started', 'computed'].includes(f.status) && (
                <Button
                  variant={f.status === 'computed' ? 'outline' : 'primary'}
                  icon={<Calculator className="h-4 w-4" />}
                  onClick={() => {
                    setLwd(f.last_working_day);
                    setComputeOpen(true);
                  }}
                >
                  {f.status === 'computed' ? 'Recompute' : 'Compute settlement'}
                </Button>
              )}
              {f.status === 'computed' && can('payroll.approve') && (
                <span title={isMaker ? 'Maker-checker: you computed this settlement.' : undefined}>
                  <Button variant="success" icon={<ShieldCheck className="h-4 w-4" />} disabled={isMaker} onClick={() => setApproveOpen(true)}>
                    Approve
                  </Button>
                </span>
              )}
              {f.status === 'approved' && can('payroll.disburse') && (
                <Button variant="success" icon={<Banknote className="h-4 w-4" />} onClick={() => setPayOpen(true)}>
                  Mark paid
                </Button>
              )}
            </>
          )
        }
      />
      <QueryState isLoading={q.isLoading} error={q.error} onRetry={q.refetch}>
        {f && (
          <div className="space-y-6">
            <Card>
              <div className="flex flex-wrap items-center justify-between gap-4">
                <EmployeeCell employee={f.employee} />
                <PayStatus status={f.status} />
              </div>
              <div className="mt-4">
                <DescriptionList
                  cols={3}
                  items={[
                    { label: 'Date of joining', value: formatDate(f.employee.date_of_joining) },
                    { label: 'Last working day', value: formatDate(f.last_working_day || null) },
                    { label: 'Computed by', value: f.computed_by ? `${f.computed_by.name} · ${formatDateTime(f.computed_at)}` : '—' },
                    { label: 'Approved by', value: f.approved_by ? `${f.approved_by.name} · ${formatDateTime(f.approved_at)}` : '—' },
                    { label: 'Payment reference', value: f.paid_reference ?? '—' },
                  ]}
                />
              </div>
            </Card>
            {f.status === 'not_started' ? (
              <Card>
                <EmptyState title="Settlement not computed" description="Compute to produce the settlement statement from final payable days, leave balance, loans and pending claims." />
              </Card>
            ) : (
              <div className="grid gap-6 lg:grid-cols-2">
                {(['earning', 'recovery'] as const).map((t) => (
                  <Card key={t}>
                    <CardHeader title={t === 'earning' ? 'Dues payable' : 'Recoveries'} />
                    <table className="w-full text-sm">
                      <tbody className="divide-y divide-slate-100">
                        {f.lines
                          .filter((l) => l.type === t)
                          .map((l) => (
                            <tr key={l.code + l.label}>
                              <td className="py-2 pr-3">
                                <p className="text-ink">{l.label}</p>
                                <p className="text-xs text-ink-muted">{l.basis}</p>
                              </td>
                              <td className="py-2 text-right align-top">
                                <Money value={l.amount} />
                              </td>
                            </tr>
                          ))}
                      </tbody>
                      <tfoot>
                        <tr className="border-t border-slate-200">
                          <td className="py-2 font-medium">Total</td>
                          <td className="py-2 text-right">
                            <Money value={t === 'earning' ? f.total_dues : f.total_recoveries} strong />
                          </td>
                        </tr>
                      </tfoot>
                    </table>
                  </Card>
                ))}
                <Card className="lg:col-span-2">
                  <div className="flex items-center justify-between rounded-lg bg-brand-50 px-4 py-3">
                    <span className="font-medium text-brand-800">Net settlement payable</span>
                    <Money value={f.net_payable} className="text-lg font-semibold text-brand-800" />
                  </div>
                  {f.recovery_capped && <Alert tone="amber" className="mt-3">Recoveries were capped at total dues as per policy.</Alert>}
                  <ul className="mt-3 list-disc space-y-1 pl-5 text-xs text-ink-muted">
                    {f.notes.map((n) => (
                      <li key={n}>{n}</li>
                    ))}
                    <li>Leave encashment rate, gratuity rule and recoverable limits are placeholders — confirm with HR/Finance.</li>
                  </ul>
                </Card>
              </div>
            )}
          </div>
        )}
      </QueryState>

      <Modal
        open={computeOpen}
        onClose={() => setComputeOpen(false)}
        size="sm"
        title="Compute settlement"
        footer={
          <>
            <Button variant="outline" onClick={() => setComputeOpen(false)}>
              Cancel
            </Button>
            <Button disabled={!lwd} loading={act.isPending} onClick={() => act.mutate({ action: 'compute', body: { last_working_day: lwd } }, { onSuccess: () => setComputeOpen(false) })}>
              Compute
            </Button>
          </>
        }
      >
        <Field label="Last working day" required>
          <Input type="date" value={lwd} onChange={(e) => setLwd(e.target.value)} />
        </Field>
      </Modal>
      <ConfirmDialog
        open={approveOpen}
        onClose={() => setApproveOpen(false)}
        tone="success"
        title="Approve settlement?"
        confirmLabel="Approve"
        loading={act.isPending}
        message={f && <span>Net payable <Money value={f.net_payable} strong /> computed by {f.computed_by?.name}. You approve as checker.</span>}
        onConfirm={() => act.mutate({ action: 'approve' }, { onSuccess: () => setApproveOpen(false) })}
      />
      <Modal
        open={payOpen}
        onClose={() => setPayOpen(false)}
        size="sm"
        title="Record settlement payment"
        description={f?.approved_by ? `Approved by ${f.approved_by.name}` : undefined}
        footer={
          <>
            <Button variant="outline" onClick={() => setPayOpen(false)}>
              Cancel
            </Button>
            <Button variant="success" disabled={refNo.trim().length < 4} loading={act.isPending} onClick={() => act.mutate({ action: 'mark-paid', body: { payment_reference: refNo.trim() } }, { onSuccess: () => setPayOpen(false) })}>
              Mark paid
            </Button>
          </>
        }
      >
        <Field label="UTR / payment reference" required>
          <Input value={refNo} onChange={(e) => setRefNo(e.target.value)} />
        </Field>
      </Modal>
    </div>
  );
}
