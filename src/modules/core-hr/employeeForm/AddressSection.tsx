import type { UseFormReturn } from 'react-hook-form';
import { Checkbox, Field, Input, Select } from '@/components/ui';
import type { EmployeeForm } from './schema';
import { STATE_OPTIONS } from './constants';
import { Grid, Section } from './parts';

type Prefix = 'present' | 'permanent';

function AddressFields({ form, prefix }: { form: UseFormReturn<EmployeeForm>; prefix: Prefix }) {
  const { register, formState, watch } = form;
  const err = formState.errors;
  const state = watch(`${prefix}_state`);
  const states = state && !STATE_OPTIONS.some((o) => o.value === state) ? [{ value: state, label: state }, ...STATE_OPTIONS] : STATE_OPTIONS;
  return (
    <>
      <Field label="Address Line 1">
        <Input {...register(`${prefix}_line1`)} autoComplete={prefix === 'present' ? 'address-line1' : 'off'} />
      </Field>
      <Field label="Address Line 2">
        <Input {...register(`${prefix}_line2`)} autoComplete={prefix === 'present' ? 'address-line2' : 'off'} />
      </Field>
      <Field label="State">
        <Select {...register(`${prefix}_state`)} options={states} placeholder="Select state" />
      </Field>
      <Field label="City">
        <Input {...register(`${prefix}_city`)} autoComplete={prefix === 'present' ? 'address-level2' : 'off'} />
      </Field>
      <Field label="Pin Code" error={err[`${prefix}_postal_code`]?.message}>
        <Input {...register(`${prefix}_postal_code`)} inputMode="numeric" maxLength={6} invalid={!!err[`${prefix}_postal_code`]} autoComplete={prefix === 'present' ? 'postal-code' : 'off'} />
      </Field>
    </>
  );
}

export function AddressSection({ form }: { form: UseFormReturn<EmployeeForm> }) {
  const { register, watch } = form;
  const same = watch('permanent_same');
  return (
    <Section id="ef-address" title="Home Address Information">
      <Grid>
        <AddressFields form={form} prefix="present" />
        <Field label="Notes">
          <Input {...register('present_notes')} placeholder="Landmark, directions…" />
        </Field>
        <div className="md:col-span-2">
          <Checkbox {...register('permanent_same')} label="Permanent address same as home" />
        </div>
        {!same && (
          <>
            <p className="text-xs font-semibold uppercase tracking-wide text-ink-muted md:col-span-2">Permanent address</p>
            <AddressFields form={form} prefix="permanent" />
          </>
        )}
      </Grid>
    </Section>
  );
}
