import type { UseFormReturn } from 'react-hook-form';
import { Field, Input, Select } from '@/components/ui';
import type { EmployeeForm } from './schema';
import { GENDERS } from './constants';
import { Grid, RadioGroup, Section } from './parts';

export function BasicSection({
  form,
  isEdit,
  codeRequired,
  currentCode,
  categories,
}: {
  form: UseFormReturn<EmployeeForm>;
  isEdit: boolean;
  codeRequired: boolean;
  /** Edit: the employee's code (read only). */
  currentCode?: string | null;
  categories: string[];
}) {
  const { register, formState, watch } = form;
  const err = formState.errors;
  const cat = watch('category');
  const catOptions = [...new Set([...categories, ...(cat ? [cat] : [])])].map((c) => ({ value: c, label: c }));

  return (
    <Section id="ef-basic" title="Basic Information">
      <Grid>
        <Field label="First Name" required error={err.first_name?.message}>
          <Input {...register('first_name')} invalid={!!err.first_name} autoComplete="given-name" />
        </Field>
        <Field label="Middle Name">
          <Input {...register('middle_name')} autoComplete="additional-name" />
        </Field>
        <Field label="Last Name" required error={err.last_name?.message}>
          <Input {...register('last_name')} invalid={!!err.last_name} autoComplete="family-name" />
        </Field>
        <Field label="Gender" required error={err.gender?.message}>
          <RadioGroup reg={register('gender')} options={GENDERS} invalid={!!err.gender} />
        </Field>
        <Field label="Date of Birth" required error={err.dob?.message}>
          <Input type="date" {...register('dob')} invalid={!!err.dob} max={new Date().toISOString().slice(0, 10)} />
        </Field>
        {isEdit ? (
          <Field label="Employee ID" hint={currentCode ? 'Employee IDs cannot be changed.' : 'Given when the employee is activated.'}>
            <Input value={currentCode ?? ''} placeholder="Not assigned yet" disabled readOnly />
          </Field>
        ) : (
          <Field label="Employee ID" required={codeRequired} error={err.employee_code?.message} hint={codeRequired ? 'Auto generation is off: enter the ID.' : 'Leave blank to auto-generate on activation.'}>
            <Input {...register('employee_code')} invalid={!!err.employee_code} placeholder={codeRequired ? 'e.g. EMP-0042' : 'Leave blank to auto-generate'} className="uppercase" />
          </Field>
        )}
        <Field label="Mobile Number" required error={err.phone?.message} htmlFor="ef-phone">
          <div className="flex">
            <span className="inline-flex h-9 items-center rounded-l-lg border border-r-0 border-slate-300 bg-slate-50 px-2.5 text-sm text-ink-muted">+91</span>
            <Input id="ef-phone" {...register('phone')} invalid={!!err.phone} inputMode="numeric" maxLength={14} placeholder="9845000000" className="rounded-l-none" autoComplete="tel-national" />
          </div>
        </Field>
        <Field label="Company Email" required error={err.work_email?.message}>
          <Input type="email" {...register('work_email')} invalid={!!err.work_email} placeholder="name@company.com" />
        </Field>
        <Field label="Email" required error={err.personal_email?.message}>
          <Input type="email" {...register('personal_email')} invalid={!!err.personal_email} autoComplete="email" />
        </Field>
        <Field label="Employee Category" required error={err.category?.message}>
          <Select {...register('category')} invalid={!!err.category} options={catOptions} placeholder="Select category" />
        </Field>
      </Grid>
    </Section>
  );
}
