import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { CalendarClock, DoorOpen, Undo2 } from 'lucide-react';
import {
  Alert,
  Button,
  Card,
  CardHeader,
  Checkbox,
  ConfirmDialog,
  DescriptionList,
  ErrorState,
  Field,
  FormGrid,
  Input,
  PageHeader,
  ProgressBar,
  Select,
  Stepper,
  Textarea,
  Timeline,
} from '@/components/ui';
import { apiErrorMessage } from '@/lib/http';
import { useApiMutation } from '@/lib/query';
import { dayjs, formatDate, formatDateTime } from '@/lib/utils';
import { keys, separationApi, useMySeparation } from '../api';
import { DetailSkeleton, EssStatus, REASON_CATEGORIES, reasonLabel } from '../components/shared';
import type { Separation } from '../types';

const invalidate = [keys.separations, keys.myRequests];

export const SEPARATION_STEPS = ['Submitted', 'Manager review', 'HR approval', 'Clearance', 'Completed'];
export function stepIndex(s: Separation) {
  switch (s.status) {
    case 'pending_manager':
      return 1;
    case 'pending_hr':
      return 2;
    case 'approved':
      return 3;
    case 'completed':
      return 5;
    default:
      return 0;
  }
}

export default function ResignationPage() {
  const q = useMySeparation();
  if (q.isLoading) return <DetailSkeleton />;
  if (q.isError || !q.data)
    return (
      <Card>
        <ErrorState message={apiErrorMessage(q.error)} onRetry={() => q.refetch()} />
      </Card>
    );
  const { current, history, notice_period_days, earliest_lwd } = q.data;

  return (
    <div className="mx-auto max-w-4xl">
      <PageHeader title="Resignation" subtitle="Submit your resignation and track notice, clearance and exit formalities." />
      {current ? <Tracker s={current} /> : <ResignationForm notice={notice_period_days} earliest={earliest_lwd} />}
      {history.length > 0 && (
        <Card className="mt-6">
          <CardHeader title="Previous requests" />
          <ul className="divide-y divide-slate-100">
            {history.map((h) => (
              <li key={h.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5 text-sm">
                <span>
                  <span className="font-mono text-xs text-ink-muted">{h.sep_no}</span> · submitted {formatDate(h.submitted_at)} · {reasonLabel(h.reason_category)}
                </span>
                <EssStatus status={h.status} />
              </li>
            ))}
          </ul>
        </Card>
      )}
    </div>
  );
}

function Tracker({ s }: { s: Separation }) {
  const [withdrawOpen, setWithdrawOpen] = useState(false);
  const withdraw = useApiMutation((reason: string) => separationApi.withdraw(s.id, reason), {
    invalidate,
    success: 'Your resignation has been withdrawn',
    onSuccess: () => setWithdrawOpen(false),
  });
  const lwd = s.confirmed_lwd ?? s.proposed_lwd;
  const daysLeft = dayjs(lwd).startOf('day').diff(dayjs().startOf('day'), 'day');
  const canWithdraw = s.status === 'pending_manager' || s.status === 'pending_hr';

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader
          title={
            <span className="flex flex-wrap items-center gap-2">
              {s.sep_no} <EssStatus status={s.status} />
            </span>
          }
          subtitle={`Submitted ${formatDateTime(s.submitted_at)}`}
          actions={
            canWithdraw ? (
              <Button variant="outline" size="sm" icon={<Undo2 className="h-4 w-4" />} onClick={() => setWithdrawOpen(true)}>
                Withdraw
              </Button>
            ) : undefined
          }
        />
        <div className="overflow-x-auto pb-1">
          <Stepper steps={SEPARATION_STEPS} current={stepIndex(s)} />
        </div>
        <div className="mt-5 grid gap-4 sm:grid-cols-3">
          <div className="rounded-lg bg-slate-50 p-3">
            <p className="text-xs text-ink-muted">{s.confirmed_lwd ? 'Confirmed last working day' : 'Proposed last working day'}</p>
            <p className="mt-1 text-lg font-semibold text-ink">{formatDate(lwd)}</p>
            {s.status !== 'completed' && <p className="text-xs text-ink-muted">{daysLeft >= 0 ? `${daysLeft} day${daysLeft === 1 ? '' : 's'} to go` : 'Passed'}</p>}
          </div>
          <div className="rounded-lg bg-slate-50 p-3">
            <p className="text-xs text-ink-muted">Notice period</p>
            <p className="mt-1 text-lg font-semibold text-ink">{s.notice_period_days} days</p>
            <p className="text-xs text-ink-muted">Ends {formatDate(s.earliest_lwd)}</p>
          </div>
          <div className="rounded-lg bg-slate-50 p-3">
            <p className="text-xs text-ink-muted">Clearance</p>
            {s.clearance && s.clearance.total > 0 ? (
              <>
                <p className="mt-1 text-lg font-semibold text-ink">
                  {s.clearance.done} / {s.clearance.total}
                </p>
                <ProgressBar value={s.clearance.done} max={s.clearance.total} tone={s.clearance.done === s.clearance.total ? 'green' : 'blue'} label="Clearance progress" />
              </>
            ) : (
              <p className="mt-1 text-sm text-ink-muted">Starts after HR approval</p>
            )}
          </div>
        </div>
        {s.early_release_requested && !s.confirmed_lwd && (
          <Alert tone="amber" className="mt-4">
            You requested early release before your notice period ends. HR will confirm the final date (notice pay recovery may apply per policy).
          </Alert>
        )}
        {s.status === 'completed' && (
          <Alert tone="green" className="mt-4" title="Separation completed">
            Your system access ends at the scheduled time and your full & final settlement has been initiated with Payroll.
          </Alert>
        )}
        {s.status === 'approved' && (
          <Alert tone="blue" className="mt-4">
            Please complete your handover and return hospital assets. Your access will be revoked at{' '}
            {s.access_revocation_at ? formatDateTime(s.access_revocation_at) : 'the end of your last working day'}.
          </Alert>
        )}
      </Card>

      <div className="grid gap-6 md:grid-cols-2">
        <Card>
          <CardHeader title="Your request" />
          <DescriptionList
            cols={1}
            items={[
              { label: 'Reason', value: reasonLabel(s.reason_category) },
              { label: 'Details', value: <span className="whitespace-pre-wrap">{s.reason}</span> },
              { label: 'Manager', value: s.manager_recommendation ? `${s.manager_recommendation === 'supported' ? 'Supported' : 'Did not support'}${s.manager_comment ? ` — “${s.manager_comment}”` : ''}` : 'Pending' },
              { label: 'HR comment', value: s.hr_comment, hidden: !s.hr_comment },
            ]}
          />
        </Card>
        <Card>
          <CardHeader title="Timeline" />
          <Timeline items={[...s.events].reverse().map((e) => ({ id: e.id, title: e.title, meta: `${e.actor_name} · ${formatDateTime(e.timestamp)}`, body: e.note }))} />
        </Card>
      </div>

      <ConfirmDialog
        open={withdrawOpen}
        onClose={() => setWithdrawOpen(false)}
        onConfirm={(reason) => withdraw.mutate(reason ?? '')}
        loading={withdraw.isPending}
        tone="danger"
        requireReason
        title="Withdraw your resignation?"
        message="Your manager and HR will be informed. You can submit a new resignation later."
        confirmLabel="Withdraw"
      />
    </div>
  );
}

const schema = z.object({
  reason_category: z.string().min(1, 'Choose a reason'),
  reason: z.string().trim().min(10, 'Please write at least 10 characters').max(2000),
  proposed_lwd: z.string().min(1, 'Choose a date'),
  early_release_requested: z.boolean(),
});
type FormValues = z.infer<typeof schema>;

function ResignationForm({ notice, earliest }: { notice: number; earliest: string }) {
  const [confirmOpen, setConfirmOpen] = useState(false);
  const {
    register,
    handleSubmit,
    watch,
    setValue,
    setError,
    getValues,
    formState: { errors },
  } = useForm<FormValues>({
    resolver: zodResolver(schema),
    defaultValues: { reason_category: '', reason: '', proposed_lwd: earliest, early_release_requested: false },
  });
  const proposed = watch('proposed_lwd');
  const early = watch('early_release_requested');
  const today = dayjs().format('YYYY-MM-DD');
  const shortBy = useMemo(() => (proposed && dayjs(proposed).isValid() ? dayjs(earliest).diff(dayjs(proposed), 'day') : 0), [proposed, earliest]);

  useEffect(() => {
    if (shortBy <= 0 && early) setValue('early_release_requested', false);
  }, [shortBy, early, setValue]);

  const create = useApiMutation((v: FormValues) => separationApi.create(v), {
    invalidate,
    success: 'Resignation submitted — your manager has been notified',
    onSuccess: () => setConfirmOpen(false),
  });

  const onValid = (v: FormValues) => {
    if (dayjs(v.proposed_lwd).isBefore(dayjs(today))) return setError('proposed_lwd', { message: 'The date cannot be in the past' });
    if (shortBy > 0 && !v.early_release_requested) return setError('early_release_requested', { message: 'Tick this to propose a date before your notice period ends' });
    setConfirmOpen(true);
  };

  return (
    <Card>
      <CardHeader title="Submit resignation" subtitle="We recommend speaking with your manager before submitting." />
      <form className="space-y-5" onSubmit={handleSubmit(onValid)} noValidate>
        <Alert tone="blue" title={`Your notice period is ${notice} days`}>
          If you submit today, your notice period ends on <strong>{formatDate(earliest)}</strong>. That is the earliest last working day unless HR agrees to an early release.
        </Alert>
        <FormGrid>
          <Field label="Reason category" required error={errors.reason_category?.message} htmlFor="rs-cat">
            <Select id="rs-cat" {...register('reason_category')} placeholder="Select…" options={REASON_CATEGORIES} invalid={!!errors.reason_category} />
          </Field>
          <Field label="Proposed last working day" required error={errors.proposed_lwd?.message} htmlFor="rs-lwd">
            <Input id="rs-lwd" type="date" min={today} {...register('proposed_lwd')} invalid={!!errors.proposed_lwd} />
          </Field>
        </FormGrid>
        {shortBy > 0 && (
          <div className="rounded-lg border border-amber-200 bg-amber-50 p-3">
            <p className="flex items-center gap-2 text-sm font-medium text-amber-900">
              <CalendarClock className="h-4 w-4" /> This date is {shortBy} day{shortBy === 1 ? '' : 's'} before your notice period ends.
            </p>
            <Checkbox className="mt-2" {...register('early_release_requested')} label="Request early release (subject to HR approval; notice pay recovery may apply)" />
            {errors.early_release_requested?.message && <p className="mt-1 text-xs text-red-600">{errors.early_release_requested.message}</p>}
          </div>
        )}
        <Field label="Reason" required error={errors.reason?.message} htmlFor="rs-reason" hint="Shared with your manager and HR.">
          <Textarea id="rs-reason" rows={4} {...register('reason')} invalid={!!errors.reason} />
        </Field>
        <div className="flex justify-end border-t border-slate-100 pt-4">
          <Button type="submit" variant="danger" icon={<DoorOpen className="h-4 w-4" />}>
            Submit resignation
          </Button>
        </div>
      </form>
      <ConfirmDialog
        open={confirmOpen}
        onClose={() => setConfirmOpen(false)}
        onConfirm={() => create.mutate(getValues())}
        loading={create.isPending}
        tone="danger"
        title="Submit your resignation?"
        message={
          <>
            Proposed last working day <strong>{formatDate(proposed)}</strong>. Your manager will be asked to confirm, then HR confirms the final date. You can withdraw until HR
            approves. Questions? <Link to="/helpdesk/new" className="text-brand-600 underline">Ask HR</Link>.
          </>
        }
        confirmLabel="Submit"
      />
    </Card>
  );
}
