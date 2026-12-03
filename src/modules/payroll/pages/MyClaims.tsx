import { useEffect, useState } from 'react';
import { Controller, useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { Plus, Receipt } from 'lucide-react';
import { Alert, Button, DataTable, EmptyState, Field, FileUpload, FormGrid, Input, Modal, PageHeader, Select, Textarea, type Column } from '@/components/ui';
import { apiErrorMessage } from '@/lib/http';
import { formatDate } from '@/lib/utils';
import { checkDuplicate, fileToMeta, useCreateClaim, useMyClaims } from '../api';
import { ClaimDrawer } from '../components/ClaimDetail';
import { CLAIM_CATEGORIES, Money, MoneyInput, PayStatus, handleFormError, labelOf, moneyStr } from '../components/common';
import type { Claim, DuplicateCheck } from '../types';

export default function MyClaims() {
  const q = useMyClaims();
  const [creating, setCreating] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const cols: Column<Claim>[] = [
    { key: 'no', header: 'Claim', cell: (c) => <span className="font-medium text-ink">{c.claim_no}</span> },
    { key: 'date', header: 'Expense date', cell: (c) => formatDate(c.expense_date) },
    { key: 'cat', header: 'Category', cell: (c) => labelOf(CLAIM_CATEGORIES, c.category) },
    { key: 'purpose', header: 'Purpose', cell: (c) => <span className="line-clamp-1 max-w-xs">{c.purpose}</span> },
    { key: 'claimed', header: 'Claimed', align: 'right', cell: (c) => <Money value={c.amount} /> },
    { key: 'approved', header: 'Approved', align: 'right', cell: (c) => <Money value={c.approved_amount} /> },
    { key: 'status', header: 'Status', cell: (c) => <PayStatus status={c.status} kind="claim" /> },
  ];
  const needsAction = q.data?.filter((c) => c.status === 'clarification') ?? [];
  return (
    <div>
      <PageHeader
        title="My claims"
        subtitle="Submit expense reimbursements with receipts and track them to payment."
        actions={
          <Button icon={<Plus className="h-4 w-4" />} onClick={() => setCreating(true)}>
            New claim
          </Button>
        }
      />
      {needsAction.length > 0 && (
        <Alert tone="amber" className="mb-4" title="Finance needs more information">
          {needsAction.map((c) => c.claim_no).join(', ')} — open the claim to respond.
        </Alert>
      )}
      <DataTable
        columns={cols}
        rows={q.data}
        rowKey={(c) => c.id}
        loading={q.isLoading}
        error={q.error ? apiErrorMessage(q.error) : null}
        onRetry={q.refetch}
        onRowClick={(c) => setOpen(c.id)}
        empty={<EmptyState icon={Receipt} title="No claims yet" description="Claim eligible expenses such as medical, CME or on-call phone bills." action={<Button onClick={() => setCreating(true)}>New claim</Button>} />}
      />
      {creating && <ClaimFormModal onClose={() => setCreating(false)} onCreated={(id) => setOpen(id)} />}
      <ClaimDrawer id={open} onClose={() => setOpen(null)} />
    </div>
  );
}

const today = () => new Date().toISOString().slice(0, 10);
const schema = z.object({
  expense_date: z
    .string()
    .min(1, 'Expense date is required')
    .refine((d) => d <= today(), 'Cannot be in the future'),
  category: z.string().min(1, 'Choose a category'),
  amount: moneyStr.refine((v) => Number(v) > 0, 'Must be more than zero'),
  purpose: z.string().trim().min(5, 'Describe the business purpose (min 5 characters)'),
  cost_center: z.string().optional(),
  receipt: z.custom<File | null>((v) => v instanceof File, 'Upload the receipt'),
});
type Form = z.infer<typeof schema>;

function ClaimFormModal({ onClose, onCreated }: { onClose: () => void; onCreated: (id: string) => void }) {
  const create = useCreateClaim();
  const { register, handleSubmit, formState, control, watch, setError } = useForm<Form>({ resolver: zodResolver(schema), defaultValues: { expense_date: today(), category: '', amount: '', purpose: '', cost_center: '', receipt: null } });
  const [dups, setDups] = useState<DuplicateCheck['duplicates']>([]);
  const [date, category, amount] = watch(['expense_date', 'category', 'amount']);
  const e = formState.errors;

  useEffect(() => {
    if (!date || !category || !moneyStr.safeParse(amount).success) return setDups([]);
    const t = setTimeout(() => {
      checkDuplicate({ expense_date: date, category, amount })
        .then((r) => setDups(r.duplicates))
        .catch(() => setDups([]));
    }, 400);
    return () => clearTimeout(t);
  }, [date, category, amount]);

  const submit = (asDraft: boolean) =>
    handleSubmit((v) =>
      create.mutate(
        { expense_date: v.expense_date, category: v.category, amount: v.amount, purpose: v.purpose, cost_center: v.cost_center || undefined, receipt: fileToMeta(v.receipt), submit: !asDraft },
        {
          onSuccess: (c) => {
            onClose();
            onCreated(c.id);
          },
          onError: (err) => handleFormError(err, setError),
        },
      ),
    )();

  return (
    <Modal
      open
      onClose={onClose}
      size="lg"
      title="New reimbursement claim"
      description="Your manager checks the business purpose, then Finance checks policy and receipts."
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="secondary" loading={create.isPending} onClick={() => submit(true)}>
            Save draft
          </Button>
          <Button loading={create.isPending} onClick={() => submit(false)}>
            Submit claim
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <FormGrid>
          <Field label="Expense date" required error={e.expense_date?.message}>
            <Input type="date" max={today()} {...register('expense_date')} />
          </Field>
          <Field label="Category" required error={e.category?.message}>
            <Select placeholder="Choose category" options={CLAIM_CATEGORIES} {...register('category')} />
          </Field>
          <Field label="Amount claimed" required error={e.amount?.message}>
            <MoneyInput {...register('amount')} />
          </Field>
          <Field label="Cost centre" hint="Defaults to your department">
            <Input {...register('cost_center')} placeholder="e.g. CC-ICU" />
          </Field>
        </FormGrid>
        <Field label="Business purpose" required error={e.purpose?.message}>
          <Textarea rows={2} {...register('purpose')} />
        </Field>
        <Field label="Receipt" required error={e.receipt?.message as string | undefined}>
          <Controller control={control} name="receipt" render={({ field }) => <FileUpload value={field.value ?? null} onChange={field.onChange} />} />
        </Field>
        {dups.length > 0 && (
          <Alert tone="amber" title="Possible duplicate">
            You already have {dups.map((d) => `${d.claim_no} (${d.status.replace(/_/g, ' ')})`).join(', ')} for the same date, category and amount. You can still submit — Finance will verify.
          </Alert>
        )}
        <p className="text-xs text-ink-muted">Category limits and receipt thresholds are pending HR/Finance confirmation; Finance may approve a lower amount with a note.</p>
      </div>
    </Modal>
  );
}
