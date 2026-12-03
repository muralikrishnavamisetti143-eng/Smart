import { useEffect } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { Alert, Button, Checkbox, Field, FormGrid, Input, Modal, Select, Skeleton, Textarea } from '@/components/ui';
import { formatTime } from '@/lib/utils';
import { useCreateRegularization, useDayDetail } from '../api';
import { REG_TYPE_OPTIONS } from '../constants';
import { fmtBizDate, isNextDay, isoToLocalHm, localToIso, orgToday, shiftDate } from '../time';
import type { RegularizationType } from '../types';
import { DailyStatusBadge, ShiftLabel } from './shared';

const NEEDS_IN: RegularizationType[] = ['missed_in', 'missed_both', 'wrong_time', 'off_site'];
const NEEDS_OUT: RegularizationType[] = ['missed_out', 'missed_both', 'wrong_time', 'off_site'];
const HM = /^\d{2}:\d{2}$/;

const schema = z
  .object({
    work_date: z.string().min(1, 'Work date is required'),
    type: z.enum(['missed_in', 'missed_out', 'missed_both', 'wrong_time', 'off_site'], { errorMap: () => ({ message: 'Choose a type' }) }),
    in_time: z.string().optional(),
    out_time: z.string().optional(),
    out_next_day: z.boolean().optional(),
    reason: z.string().trim().min(10, 'Please give a reason (at least 10 characters)').max(500),
    evidence_ref: z.string().max(200).optional(),
  })
  .superRefine((v, ctx) => {
    if (v.work_date > orgToday()) ctx.addIssue({ code: 'custom', path: ['work_date'], message: 'Cannot regularise a future date' });
    if (v.work_date < shiftDate(orgToday(), -60)) ctx.addIssue({ code: 'custom', path: ['work_date'], message: 'Only the last 60 days can be regularised' });
    if (NEEDS_IN.includes(v.type) && !HM.test(v.in_time ?? '')) ctx.addIssue({ code: 'custom', path: ['in_time'], message: 'Check-in time is required' });
    if (NEEDS_OUT.includes(v.type) && !HM.test(v.out_time ?? '')) ctx.addIssue({ code: 'custom', path: ['out_time'], message: 'Check-out time is required' });
    if (NEEDS_IN.includes(v.type) && NEEDS_OUT.includes(v.type) && v.in_time && v.out_time && !v.out_next_day && v.out_time <= v.in_time)
      ctx.addIssue({ code: 'custom', path: ['out_time'], message: 'Check-out must be after check-in (tick "next day" for night shifts)' });
  });

type FormValues = z.infer<typeof schema>;

/** Raise a regularisation — self-service, or on behalf of an employee (HR / manager). */
export function RegularizationForm({
  open,
  onClose,
  employeeId,
  employeeName,
  defaultDate,
  defaultType,
}: {
  open: boolean;
  onClose: () => void;
  /** Set when raising on behalf of someone else. */
  employeeId?: string;
  employeeName?: string;
  defaultDate?: string;
  defaultType?: RegularizationType;
}) {
  const {
    register,
    handleSubmit,
    watch,
    reset,
    setValue,
    formState: { errors },
  } = useForm<FormValues>({ resolver: zodResolver(schema), defaultValues: { work_date: defaultDate ?? shiftDate(orgToday(), -1), type: defaultType ?? 'missed_out', reason: '', out_next_day: false } });

  useEffect(() => {
    if (open) reset({ work_date: defaultDate ?? shiftDate(orgToday(), -1), type: defaultType ?? 'missed_out', reason: '', in_time: '', out_time: '', out_next_day: false, evidence_ref: '' });
  }, [open, defaultDate, defaultType, reset]);

  const date = watch('work_date');
  const type = watch('type');
  const day = useDayDetail(open ? employeeId ?? 'me' : undefined, open && date ? date : undefined);
  const rec = day.data?.record;

  // Prefill shift times as a starting point.
  useEffect(() => {
    if (!rec?.shift) return;
    if (!watch('in_time')) setValue('in_time', isoToLocalHm(rec.first_in) || rec.shift.start);
    if (!watch('out_time')) setValue('out_time', isoToLocalHm(rec.last_out) || rec.shift.end);
    setValue('out_next_day', rec.shift.crosses_midnight || isNextDay(rec.work_date, rec.last_out));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rec?.id]);

  const create = useCreateRegularization(() => onClose());

  const submit = handleSubmit((v) => {
    create.mutate({
      employee_id: employeeId,
      work_date: v.work_date,
      type: v.type,
      requested_in: NEEDS_IN.includes(v.type) && v.in_time ? localToIso(v.work_date, v.in_time) : null,
      requested_out: NEEDS_OUT.includes(v.type) && v.out_time ? localToIso(v.work_date, v.out_time, !!v.out_next_day) : null,
      reason: v.reason.trim(),
      evidence_ref: v.evidence_ref?.trim() || null,
    });
  });

  return (
    <Modal
      open={open}
      onClose={onClose}
      size="lg"
      title={employeeName ? `Regularise attendance — ${employeeName}` : 'Request attendance regularisation'}
      description="Originals are retained; the corrected times apply only after approval. Times are in the organisation timezone."
      footer={
        <>
          <Button variant="outline" onClick={onClose} disabled={create.isPending}>
            Cancel
          </Button>
          <Button onClick={submit} loading={create.isPending} disabled={!!rec?.locked}>
            Submit for approval
          </Button>
        </>
      }
    >
      <form onSubmit={submit} className="space-y-4" noValidate>
        {employeeName && <Alert tone="blue">You are raising this on behalf of {employeeName}. It will route to their reporting manager and they will be notified.</Alert>}
        <FormGrid cols={2}>
          <Field label="Work date" required error={errors.work_date?.message} htmlFor="rg-date">
            <Input id="rg-date" type="date" max={orgToday()} min={shiftDate(orgToday(), -60)} {...register('work_date')} invalid={!!errors.work_date} />
          </Field>
          <Field label="What needs correcting?" required error={errors.type?.message} htmlFor="rg-type">
            <Select id="rg-type" options={REG_TYPE_OPTIONS} {...register('type')} invalid={!!errors.type} />
          </Field>
        </FormGrid>

        <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
          <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-ink-muted">Recorded for {date ? fmtBizDate(date) : '—'}</p>
          {day.isLoading ? (
            <Skeleton className="h-10 w-full" />
          ) : day.isError ? (
            <p className="text-sm text-ink-muted">Could not load the original record.</p>
          ) : rec ? (
            <div className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
              <div>
                <p className="text-xs text-ink-muted">Shift</p>
                <ShiftLabel shift={rec.shift} />
              </div>
              <div>
                <p className="text-xs text-ink-muted">Check-in</p>
                <p className="font-medium">{rec.first_in ? formatTime(rec.first_in) : '—'}</p>
              </div>
              <div>
                <p className="text-xs text-ink-muted">Check-out</p>
                <p className="font-medium">{rec.last_out ? formatTime(rec.last_out) : '—'}</p>
              </div>
              <div>
                <p className="text-xs text-ink-muted">Status</p>
                <DailyStatusBadge status={rec.status} />
              </div>
            </div>
          ) : null}
          {rec?.locked && (
            <Alert tone="red" className="mt-3" title="Period locked">
              This attendance period is locked for payroll. Ask HR to raise an adjustment in the next open period.
            </Alert>
          )}
        </div>

        <FormGrid cols={2}>
          {NEEDS_IN.includes(type) && (
            <Field label="Correct check-in time" required error={errors.in_time?.message} htmlFor="rg-in">
              <Input id="rg-in" type="time" {...register('in_time')} invalid={!!errors.in_time} />
            </Field>
          )}
          {NEEDS_OUT.includes(type) && (
            <Field label="Correct check-out time" required error={errors.out_time?.message} htmlFor="rg-out">
              <Input id="rg-out" type="time" {...register('out_time')} invalid={!!errors.out_time} />
              <Checkbox className="mt-1.5" label="Check-out is on the next day (night shift)" {...register('out_next_day')} />
            </Field>
          )}
        </FormGrid>

        <Field label="Reason" required error={errors.reason?.message} htmlFor="rg-reason" hint="Explain what happened — your manager sees this alongside the original punches.">
          <Textarea id="rg-reason" rows={3} {...register('reason')} invalid={!!errors.reason} />
        </Field>
        <Field label="Evidence reference (optional)" htmlFor="rg-ev" hint="e.g. handover log page, incident number, training certificate id.">
          <Input id="rg-ev" {...register('evidence_ref')} />
        </Field>
      </form>
    </Modal>
  );
}
