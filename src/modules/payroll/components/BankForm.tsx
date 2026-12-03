import { Controller, useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { Alert, Button, Field, FileUpload, FormGrid, Input, Select } from '@/components/ui';
import { fileToMeta, type BankForm as BankPayload } from '../api';
import { handleFormError } from './common';

const schema = z
  .object({
    account_holder_name: z.string().trim().min(3, 'As printed on the passbook / cheque'),
    bank_name: z.string().trim().min(3, 'Bank name is required'),
    account_number: z.string().regex(/^\d{9,18}$/, 'Account number must be 9–18 digits'),
    confirm_account_number: z.string(),
    ifsc: z
      .string()
      .trim()
      .transform((v) => v.toUpperCase())
      .pipe(z.string().regex(/^[A-Z]{4}0[A-Z0-9]{6}$/, 'IFSC must be 11 characters, e.g. HDFC0001234')),
    account_type: z.enum(['savings', 'current', 'salary']),
    proof: z.custom<File | null>((v) => v instanceof File, 'Upload a cancelled cheque or passbook page'),
  })
  .refine((v) => v.account_number === v.confirm_account_number, { path: ['confirm_account_number'], message: 'Account numbers do not match' });
type Form = z.infer<typeof schema>;

/** Bank change form. The full account number is sent once over TLS for tokenisation and never displayed again. */
export function BankChangeForm({ submitLabel, loading, onSubmit, onCancel }: { submitLabel: string; loading: boolean; onSubmit: (b: BankPayload, onError: (e: unknown) => void) => void; onCancel?: () => void }) {
  const { register, handleSubmit, control, formState, setError } = useForm<Form>({ resolver: zodResolver(schema), defaultValues: { account_type: 'salary', proof: null } });
  const e = formState.errors;
  return (
    <form
      className="space-y-4"
      autoComplete="off"
      onSubmit={handleSubmit((v) => onSubmit({ ...v, proof: fileToMeta(v.proof) }, (err) => handleFormError(err, setError)))}
    >
      <FormGrid>
        <Field label="Account holder name" required error={e.account_holder_name?.message}>
          <Input {...register('account_holder_name')} />
        </Field>
        <Field label="Bank name" required error={e.bank_name?.message}>
          <Input {...register('bank_name')} />
        </Field>
        <Field label="Account number" required error={e.account_number?.message}>
          <Input type="password" inputMode="numeric" autoComplete="off" {...register('account_number')} />
        </Field>
        <Field label="Confirm account number" required error={e.confirm_account_number?.message}>
          <Input type="password" inputMode="numeric" autoComplete="off" onPaste={(ev) => ev.preventDefault()} {...register('confirm_account_number')} />
        </Field>
        <Field label="IFSC" required error={e.ifsc?.message}>
          <Input className="uppercase" {...register('ifsc')} placeholder="HDFC0001234" />
        </Field>
        <Field label="Account type" required>
          <Select options={[{ value: 'salary', label: 'Salary' }, { value: 'savings', label: 'Savings' }, { value: 'current', label: 'Current' }]} {...register('account_type')} />
        </Field>
      </FormGrid>
      <Field label="Proof (cancelled cheque / passbook / bank letter)" required error={e.proof?.message as string | undefined}>
        <Controller control={control} name="proof" render={({ field }) => <FileUpload value={field.value ?? null} onChange={field.onChange} />} />
      </Field>
      <Alert tone="blue">Payroll/Finance verifies the change before it is used. Until then salary continues to the current verified account. The account number is stored tokenised and shown masked everywhere.</Alert>
      <div className="flex justify-end gap-2">
        {onCancel && (
          <Button variant="outline" onClick={onCancel}>
            Cancel
          </Button>
        )}
        <Button type="submit" loading={loading}>
          {submitLabel}
        </Button>
      </div>
    </form>
  );
}
