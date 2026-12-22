import type { UseFormReturn } from 'react-hook-form';
import { Field, Input, Select } from '@/components/ui';
import type { Rotation, ShiftDoc } from '@/modules/company/settings/shiftsApi';
import { time12 } from '@/modules/company/settings/shiftsApi';
import type { EmployeeForm } from './schema';
import { Grid, Section } from './parts';

const ROT = '__rotational';

export function PoliciesSection({
  form,
  isEdit,
  canAssignShift,
  shifts,
  rotations,
  leaveTypes,
  showOpeningLeave,
}: {
  form: UseFormReturn<EmployeeForm>;
  isEdit: boolean;
  canAssignShift: boolean;
  shifts?: ShiftDoc[];
  rotations?: Rotation[];
  leaveTypes?: { code: string; name: string }[];
  showOpeningLeave: boolean;
}) {
  const { register, formState, watch, setValue } = form;
  const err = formState.errors;
  const mode = watch('shift_mode');
  const code = watch('shift_code');
  const pick = mode === 'rotational' ? ROT : code;
  const shiftLabel = (s: ShiftDoc) => `${s.name}${s.blocks?.[0] ? ` (${time12(s.blocks[0].start)} – ${time12(s.blocks[s.blocks.length - 1]!.end)})` : ''}`;
  const shiftOptions = [...(shifts ?? []).map((s) => ({ value: s.code, label: shiftLabel(s) })), ...(rotations?.length ? [{ value: ROT, label: 'Rotational' }] : [])];

  if (!canAssignShift && !showOpeningLeave) return null;

  return (
    <Section id="ef-policies" title="Policies">
      <Grid>
        {canAssignShift && (
          <>
            <Field label="Shift" required={!isEdit && shiftOptions.length > 0} error={err.shift_code?.message} hint={!shiftOptions.length ? 'No shifts set up yet (Company Settings → Shifts).' : isEdit ? 'Changing it applies from today.' : undefined}>
              <Select
                value={pick}
                onChange={(e) => {
                  const v = e.target.value;
                  if (v === ROT) {
                    setValue('shift_mode', 'rotational', { shouldDirty: true });
                    setValue('shift_code', '', { shouldDirty: true });
                  } else {
                    setValue('shift_mode', v ? 'fixed' : '', { shouldDirty: true });
                    setValue('shift_code', v, { shouldDirty: true, shouldValidate: formState.isSubmitted });
                  }
                }}
                invalid={!!err.shift_code}
                options={shiftOptions}
                placeholder="Select shift"
                disabled={!shiftOptions.length}
              />
            </Field>
            {mode === 'rotational' ? (
              <Field label="Rotation" required error={err.rotation_id?.message} hint="Starts on the start date.">
                <Select {...register('rotation_id')} invalid={!!err.rotation_id} options={(rotations ?? []).map((r) => ({ value: r.id, label: `${r.name} (${r.sequence.join(' → ')})` }))} placeholder="Select rotation" />
              </Field>
            ) : (
              <span className="hidden md:block" />
            )}
          </>
        )}
        {showOpeningLeave && (
          <div className="md:col-span-2">
            <p className="mb-1.5 text-xs font-medium text-ink-soft">Previous Leaves</p>
            <div className="grid gap-3 sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_minmax(0,1fr)]">
              <Field error={err.prev_leave_type?.message}>
                <Select {...register('prev_leave_type')} aria-label="Leave type" invalid={!!err.prev_leave_type} options={(leaveTypes ?? []).map((t) => ({ value: t.code, label: t.name }))} placeholder="Leave type" />
              </Field>
              <Field error={err.prev_leave_days?.message}>
                <Input type="number" min={0} step={0.5} {...register('prev_leave_days')} aria-label="Number of leaves" invalid={!!err.prev_leave_days} placeholder="Days" />
              </Field>
              <Field>
                <Select {...register('prev_leave_period')} aria-label="Period" options={[{ value: 'monthly', label: 'Monthly' }, { value: 'yearly', label: 'Yearly' }]} />
              </Field>
            </div>
            <p className="mt-1.5 text-xs text-ink-muted">
              Opening leave balance carried in from before (optional). These days are added to the assigned leave of that type.
            </p>
          </div>
        )}
      </Grid>
    </Section>
  );
}
