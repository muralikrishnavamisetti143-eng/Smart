import type { UseFormReturn } from 'react-hook-form';
import { Alert, Field, Input, Select } from '@/components/ui';
import type { Batch } from '@/modules/payroll/batches';
import type { EmployeeForm } from './schema';
import { Grid, InfoTip, RadioGroup, Section, YES_NO } from './parts';

const PF_BASE = [
  { value: 'actual', label: 'Actual basic' },
  { value: 'capped', label: 'Capped at ₹15,000' },
];

export function PayrollSection({
  form,
  editable,
  unavailableReason,
  batches,
}: {
  form: UseFormReturn<EmployeeForm>;
  editable: boolean;
  /** Shown instead of the fields when the settings cannot be changed here. */
  unavailableReason?: string;
  batches?: Batch[];
}) {
  const { register, formState, watch } = form;
  const err = formState.errors;
  const include = watch('include_in_payroll') === 'yes';
  const hra = watch('hra_mode');
  const pt = watch('pt_enabled') === 'yes';
  const pf = watch('pf_enabled') === 'yes';
  const pfMode = watch('pf_rate_mode');
  const batchId = watch('batch_id');
  const activeBatches = (batches ?? []).filter((b) => b.active || b.id === batchId);

  const hraOptions = [
    { value: 'metro', label: 'Metropolitan (50%)' },
    { value: 'non_metro', label: 'Non-Metropolitan (40%)' },
    { value: 'custom', label: 'Custom' },
    ...(hra === 'structure' ? [{ value: 'structure', label: 'As per salary structure' }] : []),
  ];

  return (
    <Section id="ef-payroll" title="Payroll Information" subtitle="Used when this employee's salary is calculated.">
      {!editable ? (
        <Alert tone="blue">{unavailableReason ?? 'Payroll settings are not available.'}</Alert>
      ) : (
        <Grid>
          <Field label="Include in Payroll">
            <RadioGroup reg={register('include_in_payroll')} options={YES_NO} />
          </Field>
          {include ? (
            <>
              <Field label="Payroll Batch" required={activeBatches.length > 0} error={err.batch_id?.message} hint={!activeBatches.length ? 'No payroll batches yet (Payroll → Batches).' : undefined}>
                <Select {...register('batch_id')} invalid={!!err.batch_id} options={activeBatches.map((b) => ({ value: b.id, label: b.name }))} placeholder="Select batch" disabled={!activeBatches.length} />
              </Field>
              <Field label="HRA" required error={err.hra_mode?.message} className="md:col-span-2">
                <RadioGroup reg={register('hra_mode')} options={hraOptions} invalid={!!err.hra_mode} />
              </Field>
              {hra === 'custom' && (
                <Field label="HRA % of basic" required error={err.hra_percent?.message}>
                  <div className="relative">
                    <Input type="number" min={0} max={100} step={0.5} {...register('hra_percent')} invalid={!!err.hra_percent} className="pr-8" />
                    <span className="pointer-events-none absolute inset-y-0 right-3 flex items-center text-sm text-ink-muted">%</span>
                  </div>
                </Field>
              )}
              <Field label="Professional Tax">
                <RadioGroup reg={register('pt_enabled')} options={YES_NO} />
              </Field>
              {pt && (
                <Field label="PT Amount (₹/month)" error={err.pt_amount?.message} hint="Default ₹200 if left blank.">
                  <Input type="number" min={0} max={2500} {...register('pt_amount')} invalid={!!err.pt_amount} placeholder="200" />
                </Field>
              )}
              <Field label="Include PF">
                <RadioGroup reg={register('pf_enabled')} options={YES_NO} />
              </Field>
              {pf && (
                <>
                  <Field label="PF Contribution Rate" error={err.pf_rate?.message}>
                    <div className="flex gap-2">
                      <Select {...register('pf_rate_mode')} options={[{ value: '12', label: '12% (standard)' }, { value: 'custom', label: 'Custom' }]} className="min-w-0 flex-1" />
                      {pfMode === 'custom' && (
                        <div className="relative w-24 shrink-0">
                          <Input type="number" min={0} max={100} step={0.5} {...register('pf_rate')} invalid={!!err.pf_rate} aria-label="PF rate %" className="pr-7" />
                          <span className="pointer-events-none absolute inset-y-0 right-2.5 flex items-center text-sm text-ink-muted">%</span>
                        </div>
                      )}
                    </div>
                  </Field>
                  <Field
                    label={
                      <span>
                        Employee PF
                        <InfoTip text="Capped = PF on basic up to ₹15,000 a month (the statutory wage ceiling). Actual = PF on the full basic." />
                      </span>
                    }
                  >
                    <RadioGroup reg={register('employee_pf')} options={PF_BASE} />
                  </Field>
                  <Field label="Employer PF">
                    <RadioGroup reg={register('employer_pf')} options={PF_BASE} />
                  </Field>
                </>
              )}
              <Field label="Include TDS" required>
                <RadioGroup reg={register('tds_enabled')} options={YES_NO} />
              </Field>
            </>
          ) : (
            <p className="self-end pb-2 text-xs text-ink-muted">This employee is skipped by payroll runs and batches.</p>
          )}
        </Grid>
      )}
    </Section>
  );
}
