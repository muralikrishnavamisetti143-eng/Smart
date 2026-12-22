import type { UseFormReturn } from 'react-hook-form';
import { Alert, Field, Input } from '@/components/ui';
import type { BankCurrent } from './api';
import type { EmployeeForm } from './schema';
import { IFSC_RE } from './constants';
import { Grid, Section } from './parts';

export function BankSection({ form, isEdit, current, pending }: { form: UseFormReturn<EmployeeForm>; isEdit: boolean; current?: BankCurrent | null; pending?: BankCurrent | null }) {
  const { register, formState, watch } = form;
  const err = formState.errors;
  const ifsc = (watch('bank_ifsc') ?? '').trim().toUpperCase();
  const ifscOk = IFSC_RE.test(ifsc);

  return (
    <Section
      id="ef-bank"
      title="Bank Information"
      subtitle={isEdit ? 'Fill in only to change the salary account. A new account is used after it is verified by payroll.' : 'Salary account. It is used after payroll verifies it.'}
    >
      {isEdit && (current || pending) && (
        <div className="mb-4 space-y-2">
          {current && (
            <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm">
              <span className="text-ink-muted">Current account: </span>
              <span className="font-medium text-ink">
                {current.bank_name} · {current.account_masked} · {current.ifsc}
              </span>
              {current.account_holder_name && <span className="text-ink-muted"> ({current.account_holder_name})</span>}
            </div>
          )}
          {pending && (
            <Alert tone="amber">
              A change to {pending.account_masked} is waiting for verification. A new entry cannot be made until it is verified or rejected.
            </Alert>
          )}
        </div>
      )}
      <Grid>
        <Field label="Bank IFSC" error={err.bank_ifsc?.message} hint={ifsc && ifscOk ? `Bank code ${ifsc.slice(0, 4)}, branch code ${ifsc.slice(5)}` : '11 characters, e.g. HDFC0001234'}>
          <Input {...register('bank_ifsc')} invalid={!!err.bank_ifsc} maxLength={11} className="uppercase" autoComplete="off" />
        </Field>
        <Field label="Bank Name" error={err.bank_name?.message}>
          <Input {...register('bank_name')} invalid={!!err.bank_name} />
        </Field>
        <Field label="Branch Name">
          <Input {...register('bank_branch')} />
        </Field>
        <Field label="Name on Account" error={err.bank_holder?.message}>
          <Input {...register('bank_holder')} invalid={!!err.bank_holder} autoComplete="off" />
        </Field>
        <Field label="Account Number" error={err.bank_account?.message}>
          <Input {...register('bank_account')} invalid={!!err.bank_account} inputMode="numeric" autoComplete="off" />
        </Field>
        <Field label="Confirm Account Number" error={err.bank_account_confirm?.message}>
          <Input {...register('bank_account_confirm')} invalid={!!err.bank_account_confirm} inputMode="numeric" autoComplete="off" onPaste={(e) => e.preventDefault()} />
        </Field>
      </Grid>
    </Section>
  );
}
