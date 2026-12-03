import { useEffect, useMemo, useState } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { CalendarCheck2, Send } from 'lucide-react';
import { Alert, Button, Card, CardHeader, Checkbox, Field, FileUpload, FormGrid, Input, Select, Skeleton, Textarea } from '@/components/ui';
import { apiErrorCode, apiErrorMessage } from '@/lib/http';
import { dayjs } from '@/lib/utils';
import { previewLeave, useApplyLeave } from '../api';
import type { LeaveBalance, LeavePreview } from '../types';
import { CoverageImpact } from './CoverageImpact';
import { fmtDays, fmtNum } from './shared';

const schema = z
  .object({
    type_code: z.string().min(1, 'Select a leave type'),
    start_date: z.string().min(1, 'Required'),
    end_date: z.string().min(1, 'Required'),
    half_day: z.boolean(),
    half_day_part: z.enum(['first', 'second']),
    reason: z.string().trim().min(5, 'Give a short reason (min 5 characters)').max(500),
  })
  .refine((v) => !v.start_date || !v.end_date || v.end_date >= v.start_date, { path: ['end_date'], message: 'End date cannot be before start date' })
  .refine((v) => !v.half_day || v.start_date === v.end_date, { path: ['half_day'], message: 'Half-day must be a single date' });

type FormValues = z.infer<typeof schema>;

export const ERROR_HINTS: Record<string, string> = {
  INSUFFICIENT_BALANCE: 'Not enough balance',
  OVERLAPPING_LEAVE: 'Overlaps another request',
  NOT_ELIGIBLE: 'Not eligible',
  MIN_NOTICE: 'Minimum notice not met',
  PERIOD_LOCKED: 'Payroll period locked',
  DOCUMENT_REQUIRED: 'Document required',
  HALF_DAY_NOT_ALLOWED: 'Half-day not allowed',
  MAX_DAYS_EXCEEDED: 'Too many days',
  NO_WORKING_DAYS: 'No working days selected',
};

export function ApplyLeaveForm({ balances, balancesLoading, employeeId, onDone }: { balances?: LeaveBalance[]; balancesLoading?: boolean; employeeId?: string; onDone?: () => void }) {
  const tomorrow = dayjs().add(1, 'day').format('YYYY-MM-DD');
  const { register, handleSubmit, watch, setValue, reset, formState } = useForm<FormValues>({
    resolver: zodResolver(schema),
    defaultValues: { type_code: '', start_date: tomorrow, end_date: tomorrow, half_day: false, half_day_part: 'first', reason: '' },
  });
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<LeavePreview | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<{ code?: string; message: string } | null>(null);
  const apply = useApplyLeave();

  const v = watch();
  const eligible = useMemo(() => (balances ?? []).filter((b) => b.eligible), [balances]);
  const selected = eligible.find((b) => b.type_code === v.type_code);
  const halfAllowed = !!selected?.half_day_allowed;
  const singleDay = v.start_date && v.start_date === v.end_date;

  useEffect(() => {
    if (v.half_day && (!halfAllowed || !singleDay)) setValue('half_day', false);
  }, [halfAllowed, singleDay, v.half_day, setValue]);

  const key = JSON.stringify([v.type_code, v.start_date, v.end_date, v.half_day, v.half_day_part, employeeId]);
  useEffect(() => {
    setSubmitError(null);
    if (!v.type_code || !v.start_date || !v.end_date || v.end_date < v.start_date) {
      setPreview(null);
      return;
    }
    let live = true;
    setPreviewing(true);
    const t = setTimeout(() => {
      previewLeave({ employee_id: employeeId, type_code: v.type_code, start_date: v.start_date, end_date: v.end_date, half_day: v.half_day, half_day_part: v.half_day ? v.half_day_part : null, reason: '' })
        .then((p) => live && (setPreview(p), setPreviewError(null)))
        .catch((e) => live && setPreviewError(apiErrorMessage(e)))
        .finally(() => live && setPreviewing(false));
    }, 350);
    return () => {
      live = false;
      clearTimeout(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  const docsMissing = !!preview?.docs_required && !file;
  const blocked = !!preview?.errors.length || docsMissing;

  const onSubmit = (values: FormValues) => {
    setSubmitError(null);
    apply.mutate(
      {
        employee_id: employeeId,
        type_code: values.type_code,
        start_date: values.start_date,
        end_date: values.end_date,
        half_day: values.half_day,
        half_day_part: values.half_day ? values.half_day_part : null,
        reason: values.reason,
        attachment_name: file?.name ?? null,
        attachment_file: file,
      },
      {
        onSuccess: () => {
          reset();
          setFile(null);
          setPreview(null);
          onDone?.();
        },
        onError: (e) => setSubmitError({ code: apiErrorCode(e), message: apiErrorMessage(e) }),
      },
    );
  };

  return (
    <div className="grid grid-cols-1 gap-5 lg:grid-cols-5">
      <Card className="lg:col-span-3">
        <CardHeader title="Apply for leave" subtitle="Days charged exclude public holidays and your weekly-offs (from the published roster where one exists)." />
        {balancesLoading ? (
          <Skeleton className="h-64" />
        ) : (
          <form onSubmit={handleSubmit(onSubmit)} className="space-y-4" noValidate>
            <Field label="Leave type" required error={formState.errors.type_code?.message} htmlFor="lv-type">
              <Select
                id="lv-type"
                placeholder="Select…"
                {...register('type_code')}
                invalid={!!formState.errors.type_code}
                options={eligible.map((b) => ({ value: b.type_code, label: b.type_code === 'LWP' ? `${b.type_name}` : `${b.type_name} — ${fmtNum(b.available)} available` }))}
              />
            </Field>
            <FormGrid>
              <Field label="From" required error={formState.errors.start_date?.message} htmlFor="lv-from">
                <Input
                  id="lv-from"
                  type="date"
                  {...register('start_date', {
                    onChange: (e) => {
                      if (!v.end_date || v.end_date < e.target.value) setValue('end_date', e.target.value);
                    },
                  })}
                />
              </Field>
              <Field label="To" required error={formState.errors.end_date?.message} htmlFor="lv-to">
                <Input id="lv-to" type="date" min={v.start_date} {...register('end_date')} invalid={!!formState.errors.end_date} />
              </Field>
            </FormGrid>
            <div className="flex flex-wrap items-center gap-4">
              <Checkbox label="Half-day" disabled={!halfAllowed || !singleDay} {...register('half_day')} />
              {v.half_day && (
                <div className="flex gap-3 text-sm" role="radiogroup" aria-label="Which half">
                  {(['first', 'second'] as const).map((p) => (
                    <label key={p} className="inline-flex items-center gap-1.5 text-ink-soft">
                      <input type="radio" value={p} {...register('half_day_part')} className="h-4 w-4 text-brand-600" />
                      {p === 'first' ? 'First half' : 'Second half'}
                    </label>
                  ))}
                </div>
              )}
              {!halfAllowed && v.type_code && <span className="text-xs text-ink-muted">Half-day not allowed for this type</span>}
              {halfAllowed && !singleDay && <span className="text-xs text-ink-muted">Half-day only for a single date</span>}
            </div>
            {formState.errors.half_day && <p className="text-xs text-red-600">{formState.errors.half_day.message}</p>}
            <Field label="Reason" required error={formState.errors.reason?.message} hint="Visible to your approver. Medical details on confidential leave types are hidden from managers." htmlFor="lv-reason">
              <Textarea id="lv-reason" {...register('reason')} invalid={!!formState.errors.reason} />
            </Field>
            <Field label="Supporting document" required={!!preview?.docs_required} hint={preview?.docs_required ? 'Required by policy for this request (e.g. medical certificate).' : 'Optional'}>
              <FileUpload value={file} onChange={setFile} />
            </Field>
            {submitError && (
              <Alert tone="red" title={submitError.code && ERROR_HINTS[submitError.code] ? ERROR_HINTS[submitError.code] : 'Could not submit'}>
                {submitError.message}
              </Alert>
            )}
            <div className="flex justify-end">
              <Button type="submit" icon={<Send className="h-4 w-4" />} loading={apply.isPending} disabled={blocked || previewing}>
                Submit request
              </Button>
            </div>
          </form>
        )}
      </Card>

      <Card className="lg:col-span-2">
        <CardHeader title="Before you submit" subtitle="Live check against policy, balance and roster" />
        {!v.type_code ? (
          <p className="text-sm text-ink-muted">Choose a leave type and dates to see days charged and your balance after.</p>
        ) : previewing && !preview ? (
          <Skeleton className="h-40" />
        ) : previewError ? (
          <Alert tone="red">{previewError}</Alert>
        ) : preview ? (
          <div className={previewing ? 'space-y-4 opacity-60' : 'space-y-4'} aria-live="polite">
            <div className="grid grid-cols-3 gap-2 text-center">
              <div className="rounded-lg bg-slate-50 p-3">
                <p className="text-xs text-ink-muted">Days charged</p>
                <p className="text-xl font-semibold text-ink">{fmtNum(preview.days)}</p>
              </div>
              <div className="rounded-lg bg-slate-50 p-3">
                <p className="text-xs text-ink-muted">Balance now</p>
                <p className="text-xl font-semibold text-ink">{v.type_code === 'LWP' ? '—' : fmtNum(preview.balance_before)}</p>
              </div>
              <div className="rounded-lg bg-slate-50 p-3">
                <p className="text-xs text-ink-muted">Balance after</p>
                <p className={preview.balance_after < 0 ? 'text-xl font-semibold text-red-600' : 'text-xl font-semibold text-ink'}>{v.type_code === 'LWP' ? '—' : fmtNum(preview.balance_after)}</p>
              </div>
            </div>
            <p className="text-xs text-ink-muted">
              {preview.calendar_days} calendar day(s) · {fmtDays(preview.days)} charged
            </p>
            {preview.excluded.length > 0 && (
              <div>
                <p className="mb-1 text-xs font-medium text-ink-soft">Not charged</p>
                <ul className="space-y-0.5 text-xs text-ink-muted">
                  {preview.excluded.map((x) => (
                    <li key={x.date} className="flex items-center gap-1.5">
                      <CalendarCheck2 className="h-3 w-3 text-emerald-600" aria-hidden />
                      {dayjs(x.date).format('ddd DD MMM')} — {x.reason}
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {preview.errors.map((e) => (
              <Alert key={e.code + e.message} tone="red" title={ERROR_HINTS[e.code] ?? 'Cannot submit'}>
                {e.message}
              </Alert>
            ))}
            {docsMissing && !preview.errors.length && (
              <Alert tone="amber" title="Document required">
                Attach a supporting document to submit this request.
              </Alert>
            )}
            {preview.warnings.map((w) => (
              <Alert key={w.code} tone="amber">
                {w.message}
              </Alert>
            ))}
            <div>
              <p className="mb-2 text-xs font-medium text-ink-soft">Roster impact</p>
              <CoverageImpact impact={preview.impact} compact />
            </div>
          </div>
        ) : null}
      </Card>
    </div>
  );
}
