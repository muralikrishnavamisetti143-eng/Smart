import { useState } from 'react';
import { FileText, Trash2 } from 'lucide-react';
import { Alert, Button, Card, CardHeader, ConfirmDialog, DescriptionList, Field, FileUpload, FormGrid, Input, Modal, Select, Textarea, Timeline } from '@/components/ui';
import { usePermissions } from '@/auth/store';
import { formatDate, formatDateTime } from '@/lib/utils';
import { fileToMeta, useAddExpense, useDeleteExpense, useTravelAction } from '../api';
import { cmpMoney, subMoney } from '../money';
import { EXPENSE_TYPES, EmployeeCell, Money, MoneyInput, PayStatus, PlaceholderNote, TRAVEL_MODES, labelOf, moneyStr } from './common';
import type { TravelRequest } from '../types';

function Amount({ label, value, tone }: { label: string; value: string | null; tone?: string }) {
  return (
    <Card className="text-center" padded>
      <p className="text-xs text-ink-muted">{label}</p>
      {value ? <Money value={value} className={`text-base font-semibold ${tone ?? 'text-ink'}`} /> : <p className="text-base text-ink-muted">—</p>}
    </Card>
  );
}

export function TravelDetail({ trip: t }: { trip: TravelRequest }) {
  const { can, user } = usePermissions();
  const act = useTravelAction();
  const del = useDeleteExpense(t.id);
  const mine = t.employee.id === user?.employee_id;
  const [dlg, setDlg] = useState<null | 'approve' | 'reject' | 'cancel' | 'settle' | 'return' | 'submit'>(null);
  const close = () => setDlg(null);
  const run = (action: Parameters<typeof act.mutate>[0]['action'], body?: unknown) => act.mutate({ id: t.id, action, body }, { onSuccess: close });
  const tripOver = t.return_at <= new Date().toISOString().slice(0, 10);

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <EmployeeCell employee={t.employee} />
        <PayStatus status={t.status} kind="travel" />
      </div>
      <DescriptionList
        cols={2}
        items={[
          { label: 'Purpose', value: t.purpose },
          { label: 'Route', value: `${t.origin} → ${t.destination}` },
          { label: 'Dates', value: `${formatDate(t.departure_at)} – ${formatDate(t.return_at)}` },
          { label: 'Mode', value: labelOf(TRAVEL_MODES, t.mode) },
          { label: 'Cost centre', value: t.cost_center },
          { label: 'Approver', value: t.approver?.name ?? 'HR Manager' },
        ]}
      />
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
        <Amount label="Estimated" value={t.estimated_cost} />
        <Amount label="Approved" value={t.approved_amount} tone="text-emerald-700" />
        <Amount label="Actual (receipts)" value={t.expenses.length ? t.actual_total : null} />
        <Amount label="Per-diem estimate" value={t.allowance_estimate} />
        <Amount label="Settled" value={t.settled_amount} tone="text-brand-700" />
      </div>
      {t.allowance_estimate && (
        <p className="flex items-center gap-2 text-xs text-ink-muted">
          <PlaceholderNote /> Per-diem and travel rates are placeholders until HR/Finance approve the travel policy.
        </p>
      )}
      {t.approved_amount && t.expenses.length > 0 && cmpMoney(t.actual_total, t.approved_amount) > 0 && (
        <Alert tone="amber">Actual expenses exceed the approved amount by <Money value={subMoney(t.actual_total, t.approved_amount)} />. Finance may settle up to the approved amount or record a justification.</Alert>
      )}

      <Card padded>
        <CardHeader title="Actual expenses" subtitle={t.status === 'approved' && mine ? 'Add each bill with its receipt, then submit for settlement.' : undefined} />
        {t.expenses.length === 0 ? (
          <p className="text-sm text-ink-muted">{t.status === 'approved' ? 'No expenses recorded yet.' : 'Expenses are recorded after approval.'}</p>
        ) : (
          <table className="w-full text-sm">
            <tbody className="divide-y divide-slate-100">
              {t.expenses.map((x) => (
                <tr key={x.id}>
                  <td className="py-2 pr-2">
                    <p className="text-ink">{labelOf(EXPENSE_TYPES, x.expense_type)}</p>
                    <p className="text-xs text-ink-muted">
                      {formatDate(x.expense_date)} · {x.description || '—'} {x.receipt && <span className="inline-flex items-center gap-0.5"><FileText className="h-3 w-3" /> {x.receipt.name}</span>}
                    </p>
                  </td>
                  <td className="py-2 text-right align-top">
                    <Money value={x.amount} />
                  </td>
                  {mine && t.status === 'approved' && (
                    <td className="w-10 py-2 text-right align-top">
                      <button className="rounded p-1 text-ink-muted hover:bg-slate-100 hover:text-red-600" aria-label="Remove expense" onClick={() => del.mutate(x.id)}>
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {mine && t.status === 'approved' && <ExpenseForm trip={t} />}
      </Card>

      {t.settlement && (
        <Alert tone="green" title="Settled">
          <Money value={t.settlement.amount} strong /> · ref {t.settlement.payment_reference} · {formatDate(t.settlement.payment_date)} · by {t.settlement.settled_by_name}
          {t.settlement.note && <p className="mt-1">{t.settlement.note}</p>}
        </Alert>
      )}

      <div className="flex flex-wrap gap-2 border-t border-slate-100 pt-4">
        {t.can_decide && t.status === 'submitted' && (
          <>
            <Button variant="success" onClick={() => setDlg('approve')}>
              Approve
            </Button>
            <Button variant="outline" onClick={() => setDlg('reject')}>
              Reject
            </Button>
          </>
        )}
        {mine && t.status === 'approved' && (
          <span title={!tripOver ? 'Submit after the return date' : !t.expenses.length ? 'Add at least one expense' : undefined}>
            <Button disabled={!tripOver || !t.expenses.length} onClick={() => setDlg('submit')}>
              Submit expenses for settlement
            </Button>
          </span>
        )}
        {mine && ['submitted', 'approved'].includes(t.status) && !t.expenses.length && (
          <Button variant="ghost" onClick={() => setDlg('cancel')}>
            Cancel request
          </Button>
        )}
        {can('travel.settle') && t.status === 'expenses_submitted' && (
          <>
            <span title={mine ? 'You cannot settle your own travel.' : undefined}>
              <Button variant="success" disabled={mine} onClick={() => setDlg('settle')}>
                Settle
              </Button>
            </span>
            <Button variant="outline" disabled={mine} onClick={() => setDlg('return')}>
              Return for correction
            </Button>
          </>
        )}
      </div>

      <Card padded>
        <CardHeader title="History" />
        <Timeline items={t.history.map((h) => ({ id: h.id, title: h.action.replace(/_/g, ' '), meta: `${h.by_name} · ${formatDateTime(h.at)}`, body: h.comment ?? undefined, tone: /reject/.test(h.action) ? 'red' : /settled|approved/.test(h.action) ? 'green' : undefined }))} />
      </Card>

      {dlg === 'approve' && <ApproveTravelModal trip={t} loading={act.isPending} onClose={close} onSubmit={(b) => run('approve', b)} />}
      <ConfirmDialog open={dlg === 'reject'} onClose={close} tone="danger" requireReason title={`Reject ${t.travel_no}`} confirmLabel="Reject" loading={act.isPending} onConfirm={(reason) => run('reject', { reason })} />
      <ConfirmDialog open={dlg === 'cancel'} onClose={close} tone="danger" title="Cancel this travel request?" confirmLabel="Cancel request" loading={act.isPending} onConfirm={(reason) => run('cancel', { reason })} />
      <ConfirmDialog open={dlg === 'submit'} onClose={close} title="Submit actual expenses?" message={<span>Actuals <Money value={t.actual_total} strong /> go to Finance for settlement. Expenses can't be edited afterwards unless Finance returns them.</span>} confirmLabel="Submit" loading={act.isPending} onConfirm={() => run('submit-expenses')} />
      <ConfirmDialog open={dlg === 'return'} onClose={close} requireReason title="Return expenses for correction" confirmLabel="Return" loading={act.isPending} onConfirm={(reason) => run('return', { reason })} />
      {dlg === 'settle' && <SettleModal trip={t} loading={act.isPending} onClose={close} onSubmit={(b) => run('settle', b)} />}
    </div>
  );
}

function ExpenseForm({ trip }: { trip: TravelRequest }) {
  const add = useAddExpense(trip.id);
  const [type, setType] = useState('');
  const [date, setDate] = useState(trip.departure_at);
  const [amount, setAmount] = useState('');
  const [desc, setDesc] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [err, setErr] = useState<Record<string, string>>({});
  const reset = () => {
    setType('');
    setAmount('');
    setDesc('');
    setFile(null);
    setErr({});
  };
  return (
    <div className="mt-4 space-y-3 rounded-lg border border-dashed border-slate-300 p-3">
      <p className="text-xs font-medium text-ink-soft">Add expense</p>
      <FormGrid cols={3}>
        <Field label="Type" required error={err.expense_type}>
          <Select placeholder="Choose" options={EXPENSE_TYPES} value={type} onChange={(e) => setType(e.target.value)} />
        </Field>
        <Field label="Date" required error={err.expense_date}>
          <Input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
        </Field>
        <Field label="Amount" required error={err.amount ?? (amount && !moneyStr.safeParse(amount).success ? 'Invalid amount' : undefined)}>
          <MoneyInput value={amount} onChange={(e) => setAmount(e.target.value)} />
        </Field>
      </FormGrid>
      <Field label="Description">
        <Input value={desc} onChange={(e) => setDesc(e.target.value)} placeholder="e.g. 2 nights, hotel near venue" />
      </Field>
      <Field label="Receipt / bill" required error={err.receipt}>
        <FileUpload value={file} onChange={setFile} />
      </Field>
      <Button
        size="sm"
        loading={add.isPending}
        disabled={!type || !date || !moneyStr.safeParse(amount).success || !file}
        onClick={() =>
          add.mutate(
            { expense_type: type, expense_date: date, amount, description: desc, receipt: fileToMeta(file) },
            {
              onSuccess: reset,
              onError: (e) => {
                const fe = (e as { response?: { data?: { error?: { field_errors?: Record<string, string>; message?: string } } } }).response?.data?.error;
                setErr(fe?.field_errors ?? { amount: fe?.message ?? 'Could not add expense' });
              },
            },
          )
        }
      >
        Add expense
      </Button>
    </div>
  );
}

function ApproveTravelModal({ trip, loading, onClose, onSubmit }: { trip: TravelRequest; loading: boolean; onClose: () => void; onSubmit: (b: { approved_amount: string; comment?: string }) => void }) {
  const [amount, setAmount] = useState(trip.estimated_cost);
  const [comment, setComment] = useState('');
  const valid = moneyStr.safeParse(amount).success && cmpMoney(amount, '0') > 0;
  const over = valid && cmpMoney(amount, trip.estimated_cost) > 0;
  return (
    <Modal
      open
      onClose={onClose}
      size="sm"
      title={`Approve ${trip.travel_no}`}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="success" disabled={!valid || over} loading={loading} onClick={() => onSubmit({ approved_amount: amount, comment: comment.trim() || undefined })}>
            Approve
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Field label={`Approved amount (estimate ₹${trip.estimated_cost})`} required error={over ? 'Cannot exceed the estimate' : undefined}>
          <MoneyInput value={amount} onChange={(e) => setAmount(e.target.value)} />
        </Field>
        <Field label="Comment">
          <Textarea value={comment} onChange={(e) => setComment(e.target.value)} />
        </Field>
      </div>
    </Modal>
  );
}

function SettleModal({ trip, loading, onClose, onSubmit }: { trip: TravelRequest; loading: boolean; onClose: () => void; onSubmit: (b: { settled_amount: string; payment_reference: string; payment_date: string; note?: string }) => void }) {
  const today = new Date().toISOString().slice(0, 10);
  const suggested = trip.approved_amount && cmpMoney(trip.actual_total, trip.approved_amount) > 0 ? trip.approved_amount : trip.actual_total;
  const [amount, setAmount] = useState(suggested);
  const [refNo, setRefNo] = useState('');
  const [date, setDate] = useState(today);
  const [note, setNote] = useState('');
  const valid = moneyStr.safeParse(amount).success;
  const overApproved = valid && cmpMoney(amount, trip.approved_amount ?? '0') > 0;
  return (
    <Modal
      open
      onClose={onClose}
      title={`Settle ${trip.travel_no}`}
      description="Settlement is Finance-only and audited."
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="success" disabled={!valid || refNo.trim().length < 4 || !date || (overApproved && note.trim().length < 3)} loading={loading} onClick={() => onSubmit({ settled_amount: amount, payment_reference: refNo.trim(), payment_date: date, note: note.trim() || undefined })}>
            Settle
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <DescriptionList
          cols={2}
          items={[
            { label: 'Approved', value: <Money value={trip.approved_amount} /> },
            { label: 'Actual (receipts)', value: <Money value={trip.actual_total} /> },
            { label: 'Per-diem estimate', value: <span className="inline-flex items-center gap-2"><Money value={trip.allowance_estimate} /> <PlaceholderNote /></span> },
          ]}
        />
        <FormGrid>
          <Field label="Settlement amount" required>
            <MoneyInput value={amount} onChange={(e) => setAmount(e.target.value)} />
          </Field>
          <Field label="Payment date" required>
            <Input type="date" max={today} value={date} onChange={(e) => setDate(e.target.value)} />
          </Field>
          <Field label="Payment reference" required>
            <Input value={refNo} onChange={(e) => setRefNo(e.target.value)} placeholder="NEFT / UTR" />
          </Field>
        </FormGrid>
        <Field label="Note" required={overApproved} hint={overApproved ? 'Amount exceeds approved — justification required' : undefined}>
          <Textarea value={note} onChange={(e) => setNote(e.target.value)} />
        </Field>
      </div>
    </Modal>
  );
}
