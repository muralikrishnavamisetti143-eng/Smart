import { useState } from 'react';
import { AlertTriangle, FileText } from 'lucide-react';
import { Alert, Button, Card, CardHeader, Checkbox, ConfirmDialog, DescriptionList, Drawer, Field, FileUpload, FormGrid, Input, Modal, Textarea, Timeline } from '@/components/ui';
import { usePermissions } from '@/auth/store';
import { formatDate, formatDateTime } from '@/lib/utils';
import { fileToMeta, useApprovalDecision, useClaim, useClaimAction } from '../api';
import { cmpMoney } from '../money';
import { CLAIM_CATEGORIES, EmployeeCell, Money, MoneyInput, PayStatus, QueryState, labelOf, moneyStr } from './common';
import type { Claim } from '../types';

export function ClaimDrawer({ id, onClose }: { id: string | null; onClose: () => void }) {
  const q = useClaim(id);
  return (
    <Drawer open={!!id} onClose={onClose} width="lg" title={q.data ? `Claim ${q.data.claim_no}` : 'Claim'}>
      <QueryState isLoading={q.isLoading} error={q.error} onRetry={q.refetch}>
        {q.data && <ClaimDetail claim={q.data} />}
      </QueryState>
    </Drawer>
  );
}

type Dlg = null | 'mgr-approve' | 'mgr-reject' | 'fin-approve' | 'fin-reject' | 'clarify' | 'respond' | 'pay' | 'cancel';

export function ClaimDetail({ claim: c }: { claim: Claim }) {
  const { can, user } = usePermissions();
  const act = useClaimAction();
  const decide = useApprovalDecision();
  const [dlg, setDlg] = useState<Dlg>(null);
  const mine = c.employee.id === user?.employee_id;
  const close = () => setDlg(null);
  const run = (action: Parameters<typeof act.mutate>[0]['action'], body?: unknown) => act.mutate({ id: c.id, action, body }, { onSuccess: close });

  const financeCanReview = can('reimbursement.review') && c.status === 'manager_approved';
  const canPay = can('reimbursement.pay') && ['approved', 'partially_approved'].includes(c.status);

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <EmployeeCell employee={c.employee} />
        <PayStatus status={c.status} kind="claim" />
      </div>
      {c.duplicate_of.length > 0 && c.status !== 'paid' && (
        <Alert tone="amber" title="Possible duplicate">
          Same date, category and amount as {c.duplicate_of.join(', ')}. Finance must confirm it is not a duplicate before approval.
        </Alert>
      )}
      {c.status === 'clarification' && (
        <Alert tone="amber" title="Clarification requested by Finance">
          {c.clarification_question}
        </Alert>
      )}
      {c.clarification_response && <Alert tone="blue" title="Employee response">{c.clarification_response}</Alert>}
      <div className="grid grid-cols-2 gap-3">
        <Card className="text-center">
          <p className="text-xs text-ink-muted">Claimed</p>
          <Money value={c.amount} className="text-lg font-semibold text-ink" />
        </Card>
        <Card className="text-center">
          <p className="text-xs text-ink-muted">Approved</p>
          {c.approved_amount ? <Money value={c.approved_amount} className="text-lg font-semibold text-emerald-700" /> : <p className="text-lg text-ink-muted">—</p>}
        </Card>
      </div>
      <DescriptionList
        cols={2}
        items={[
          { label: 'Expense date', value: formatDate(c.expense_date) },
          { label: 'Category', value: labelOf(CLAIM_CATEGORIES, c.category) },
          { label: 'Purpose', value: c.purpose },
          { label: 'Cost centre', value: c.cost_center },
          { label: 'Manager', value: c.manager?.name ?? 'Routed directly to Finance' },
          { label: 'Receipt', value: c.receipt ? <span className="inline-flex items-center gap-1"><FileText className="h-3.5 w-3.5" /> {c.receipt.name}</span> : '—' },
          { label: 'Finance note', value: c.finance_note, hidden: !c.finance_note },
          { label: 'Payout', value: c.payout_mode === 'payroll' ? `Via payroll${c.payout_run_no ? ` (${c.payout_run_no})` : ' — next run'}` : c.payout_mode === 'separate' ? 'Separate payment' : '—' },
          { label: 'Payment', value: c.payment ? `${formatDate(c.payment.payment_date)} · ${c.payment.payment_reference} · by ${c.payment.paid_by_name}` : '—', hidden: !c.payment },
        ]}
      />

      <div className="flex flex-wrap gap-2 border-t border-slate-100 pt-4">
        {c.can_decide_manager && c.status === 'submitted' && (
          <>
            <Button variant="success" onClick={() => setDlg('mgr-approve')}>
              Approve (manager)
            </Button>
            <Button variant="outline" onClick={() => setDlg('mgr-reject')}>
              Reject
            </Button>
          </>
        )}
        {financeCanReview && (
          <>
            <span title={mine ? 'You cannot approve your own claim.' : undefined}>
              <Button variant="success" disabled={mine} onClick={() => setDlg('fin-approve')}>
                Approve / partial
              </Button>
            </span>
            <Button variant="outline" disabled={mine} onClick={() => setDlg('clarify')}>
              Request clarification
            </Button>
            <Button variant="outline" disabled={mine} onClick={() => setDlg('fin-reject')}>
              Reject
            </Button>
          </>
        )}
        {can('reimbursement.review') && c.status === 'clarification' && !mine && (
          <Button variant="outline" onClick={() => setDlg('fin-reject')}>
            Reject
          </Button>
        )}
        {canPay && (
          <>
            <span title={mine ? 'You cannot pay your own claim.' : undefined}>
              <Button disabled={mine} onClick={() => setDlg('pay')}>
                Mark paid
              </Button>
            </span>
            <Button variant="outline" disabled={mine} loading={act.isPending && act.variables?.action === 'queue-payroll'} onClick={() => run('queue-payroll', { undo: c.payout_mode === 'payroll' })}>
              {c.payout_mode === 'payroll' ? 'Remove from payroll queue' : 'Pay via next payroll'}
            </Button>
          </>
        )}
        {mine && c.status === 'draft' && <Button onClick={() => run('submit')}>Submit</Button>}
        {mine && c.status === 'clarification' && <Button onClick={() => setDlg('respond')}>Respond</Button>}
        {mine && ['draft', 'submitted', 'clarification'].includes(c.status) && (
          <Button variant="ghost" onClick={() => setDlg('cancel')}>
            Withdraw
          </Button>
        )}
        {mine && financeCanReview && <p className="w-full text-xs text-ink-muted">Your own claim is reviewed by another Finance user.</p>}
      </div>

      <Card padded>
        <CardHeader title="History" />
        <Timeline items={c.history.map((h) => ({ id: h.id, title: h.action.replace(/_/g, ' '), meta: `${h.by_name} · ${formatDateTime(h.at)}`, body: h.comment ?? undefined, tone: /reject/.test(h.action) ? 'red' : /paid|approved/.test(h.action) ? 'green' : undefined }))} />
      </Card>

      <ConfirmDialog open={dlg === 'mgr-approve'} onClose={close} tone="success" title="Approve business purpose?" message="Forwards the claim to Finance for policy and duplicate checks." confirmLabel="Approve" loading={decide.isPending} onConfirm={(comment) => c.approval_id && decide.mutate({ approvalId: c.approval_id, decision: 'approve', comment }, { onSuccess: close })} />
      <ConfirmDialog open={dlg === 'mgr-reject'} onClose={close} tone="danger" requireReason title="Reject claim" confirmLabel="Reject" loading={decide.isPending} onConfirm={(comment) => c.approval_id && decide.mutate({ approvalId: c.approval_id, decision: 'reject', comment }, { onSuccess: close })} />
      <ConfirmDialog open={dlg === 'fin-reject'} onClose={close} tone="danger" requireReason title="Reject claim" confirmLabel="Reject" loading={act.isPending} onConfirm={(reason) => run('reject', { reason })} />
      <ConfirmDialog open={dlg === 'cancel'} onClose={close} tone="danger" title="Withdraw this claim?" confirmLabel="Withdraw" loading={act.isPending} onConfirm={() => run('cancel')} />
      {dlg === 'fin-approve' && <FinanceApproveModal claim={c} onClose={close} />}
      {dlg === 'clarify' && <TextModal title="Request clarification" label="Question for the employee" cta="Send" loading={act.isPending} onClose={close} onSubmit={(t) => run('clarify', { question: t })} />}
      {dlg === 'respond' && <RespondModal loading={act.isPending} onClose={close} onSubmit={(response, receipt) => run('respond', { response, receipt })} />}
      {dlg === 'pay' && <PayModal claim={c} loading={act.isPending} onClose={close} onSubmit={(b) => run('mark-paid', b)} />}
    </div>
  );
}

function FinanceApproveModal({ claim, onClose }: { claim: Claim; onClose: () => void }) {
  const act = useClaimAction();
  const [amount, setAmount] = useState(claim.amount);
  const [note, setNote] = useState('');
  const [ack, setAck] = useState(false);
  const valid = moneyStr.safeParse(amount).success && cmpMoney(amount, '0') > 0;
  const over = valid && cmpMoney(amount, claim.amount) > 0;
  const partial = valid && cmpMoney(amount, claim.amount) < 0;
  const dupBlock = claim.duplicate_of.length > 0 && !ack;
  return (
    <Modal
      open
      onClose={onClose}
      size="sm"
      title={`Approve ${claim.claim_no}`}
      description="Approved amount is recorded separately from the claimed amount."
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="success" disabled={!valid || over || (partial && note.trim().length < 3) || dupBlock} loading={act.isPending} onClick={() => act.mutate({ id: claim.id, action: 'approve', body: { approved_amount: amount, note: note.trim() || undefined, acknowledge_duplicate: ack } }, { onSuccess: onClose })}>
            {partial ? 'Approve partially' : 'Approve in full'}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Field label={`Approved amount (claimed ₹${claim.amount})`} required error={over ? 'Cannot exceed the claimed amount' : !valid && amount ? 'Enter an amount like 1250.00' : undefined}>
          <MoneyInput value={amount} onChange={(e) => setAmount(e.target.value)} />
        </Field>
        <Field label="Note" required={partial} hint={partial ? 'Required for partial approval (e.g. policy limit applied)' : undefined}>
          <Textarea value={note} onChange={(e) => setNote(e.target.value)} />
        </Field>
        {claim.duplicate_of.length > 0 && (
          <Alert tone="amber" title="Duplicate check">
            <Checkbox checked={ack} onChange={(e) => setAck(e.target.checked)} label={`I checked ${claim.duplicate_of.join(', ')} — this is not a duplicate.`} />
          </Alert>
        )}
      </div>
    </Modal>
  );
}

function TextModal({ title, label, cta, loading, onClose, onSubmit }: { title: string; label: string; cta: string; loading: boolean; onClose: () => void; onSubmit: (t: string) => void }) {
  const [t, setT] = useState('');
  return (
    <Modal
      open
      onClose={onClose}
      size="sm"
      title={title}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button disabled={t.trim().length < 5} loading={loading} onClick={() => onSubmit(t.trim())}>
            {cta}
          </Button>
        </>
      }
    >
      <Field label={label} required>
        <Textarea value={t} onChange={(e) => setT(e.target.value)} rows={4} />
      </Field>
    </Modal>
  );
}

function RespondModal({ loading, onClose, onSubmit }: { loading: boolean; onClose: () => void; onSubmit: (response: string, receipt: ReturnType<typeof fileToMeta>) => void }) {
  const [t, setT] = useState('');
  const [file, setFile] = useState<File | null>(null);
  return (
    <Modal
      open
      onClose={onClose}
      size="sm"
      title="Respond to Finance"
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button disabled={t.trim().length < 3} loading={loading} onClick={() => onSubmit(t.trim(), fileToMeta(file))}>
            Send & resubmit
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Field label="Your response" required>
          <Textarea value={t} onChange={(e) => setT(e.target.value)} rows={3} />
        </Field>
        <Field label="Replace receipt (optional)">
          <FileUpload value={file} onChange={setFile} />
        </Field>
      </div>
    </Modal>
  );
}

function PayModal({ claim, loading, onClose, onSubmit }: { claim: Claim; loading: boolean; onClose: () => void; onSubmit: (b: { payment_date: string; payment_reference: string }) => void }) {
  const today = new Date().toISOString().slice(0, 10);
  const [date, setDate] = useState(today);
  const [refNo, setRefNo] = useState('');
  return (
    <Modal
      open
      onClose={onClose}
      size="sm"
      title={`Pay ${claim.claim_no}`}
      description="Finance-only, audited. Pays the approved amount only."
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="success" disabled={!date || refNo.trim().length < 4} loading={loading} onClick={() => onSubmit({ payment_date: date, payment_reference: refNo.trim() })}>
            Mark paid
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <div className="flex items-center justify-between rounded-lg bg-slate-50 px-3 py-2 text-sm">
          <span>Approved amount</span>
          <Money value={claim.approved_amount} strong />
        </div>
        <FormGrid>
          <Field label="Payment date" required>
            <Input type="date" max={today} value={date} onChange={(e) => setDate(e.target.value)} />
          </Field>
          <Field label="Payment reference" required>
            <Input value={refNo} onChange={(e) => setRefNo(e.target.value)} placeholder="NEFT / UTR" />
          </Field>
        </FormGrid>
        {claim.duplicate_of.length > 0 && (
          <p className="flex items-center gap-1 text-xs text-amber-700">
            <AlertTriangle className="h-3.5 w-3.5" /> Duplicate check was acknowledged at approval.
          </p>
        )}
      </div>
    </Modal>
  );
}
