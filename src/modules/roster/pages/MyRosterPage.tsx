import { useEffect, useMemo, useState } from 'react';
import { ArrowLeftRight, CalendarDays, ChevronLeft, ChevronRight, List, Megaphone, PhoneCall } from 'lucide-react';
import { Alert, Avatar, Badge, Button, Card, ConfirmDialog, EmptyState, ErrorState, Field, Modal, PageHeader, Select, Skeleton, StatusBadge, Tabs, Textarea } from '@/components/ui';
import { usePermissions } from '@/auth/store';
import { apiErrorMessage } from '@/lib/http';
import { cn, dayjs, formatDateTime, fromNow } from '@/lib/utils';
import { useMyShifts, useOnCall, useOpenShiftAction, useOpenShifts, useRequestSwap, useShifts, useSwapAction, useSwaps, useTeamRoster, type SwapView } from '../api';
import { ShiftChip, shiftTime } from '../components/ShiftBits';
import type { MyShift } from '../types';

const SWAP_LABEL: Record<string, string> = { requested: 'Awaiting colleague', accepted: 'Awaiting manager' };

export function MyRosterPage() {
  const { can, user } = usePermissions();
  const [tab, setTab] = useState('shifts');
  const swaps = useSwaps('mine', 'open');
  const incoming = (swaps.data ?? []).filter((s) => s.to_emp === user?.employee_id && s.status === 'requested').length;
  return (
    <div>
      <PageHeader title="My roster" subtitle="Your published shifts, swap requests, open shifts you can pick up and on-call duty." />
      <Tabs
        className="mb-5"
        value={tab}
        onChange={setTab}
        tabs={[
          { key: 'shifts', label: 'My shifts' },
          { key: 'swaps', label: 'Swaps', count: incoming || undefined },
          { key: 'open', label: 'Open shifts', hidden: !can('self.openshift.volunteer') },
          { key: 'oncall', label: 'On-call' },
        ]}
      />
      {tab === 'shifts' && <MyShiftsTab />}
      {tab === 'swaps' && <MySwapsTab />}
      {tab === 'open' && <MyOpenShiftsTab />}
      {tab === 'oncall' && <MyOnCallTab />}
    </div>
  );
}

/* ---------------- My shifts ---------------- */
function MyShiftsTab() {
  const { can } = usePermissions();
  const today = dayjs().format('YYYY-MM-DD');
  const [mode, setMode] = useState<'list' | 'week'>('list');
  const [weekStart, setWeekStart] = useState(dayjs().subtract((dayjs().day() + 6) % 7, 'day').format('YYYY-MM-DD'));
  const [swapFor, setSwapFor] = useState<MyShift | null>(null);
  const from = mode === 'week' ? weekStart : today;
  const to = mode === 'week' ? dayjs(weekStart).add(6, 'day').format('YYYY-MM-DD') : dayjs().add(28, 'day').format('YYYY-MM-DD');
  const q = useMyShifts(from, to);
  const items = (q.data ?? []).filter((s) => s.status === 'scheduled');
  const next = items.find((s) => s.date >= today);
  const totalHours = Math.round(items.reduce((a, s) => a + (s.shift?.type !== 'on_call' ? s.shift?.hours ?? 0 : 0), 0) * 10) / 10;

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <div className="inline-flex rounded-lg border border-slate-200 bg-white p-0.5" role="group" aria-label="View">
          <Button size="sm" variant={mode === 'list' ? 'secondary' : 'ghost'} icon={<List className="h-3.5 w-3.5" />} onClick={() => setMode('list')} aria-pressed={mode === 'list'}>
            Upcoming
          </Button>
          <Button size="sm" variant={mode === 'week' ? 'secondary' : 'ghost'} icon={<CalendarDays className="h-3.5 w-3.5" />} onClick={() => setMode('week')} aria-pressed={mode === 'week'}>
            Week
          </Button>
        </div>
        {mode === 'week' && (
          <div className="flex items-center gap-1">
            <Button size="icon" variant="ghost" aria-label="Previous week" onClick={() => setWeekStart(dayjs(weekStart).subtract(7, 'day').format('YYYY-MM-DD'))}>
              <ChevronLeft className="h-4 w-4" />
            </Button>
            <span className="text-sm font-medium text-ink">
              {dayjs(weekStart).format('DD MMM')} – {dayjs(weekStart).add(6, 'day').format('DD MMM YYYY')}
            </span>
            <Button size="icon" variant="ghost" aria-label="Next week" onClick={() => setWeekStart(dayjs(weekStart).add(7, 'day').format('YYYY-MM-DD'))}>
              <ChevronRight className="h-4 w-4" />
            </Button>
          </div>
        )}
      </div>
      {q.isLoading && <Skeleton className="h-64 w-full" />}
      {q.isError && <ErrorState message={apiErrorMessage(q.error)} onRetry={() => q.refetch()} />}
      {q.data && mode === 'list' && (
        <>
          {next && (
            <Card className="mb-4 border-brand-200 bg-brand-50/40">
              <p className="text-xs font-medium uppercase text-brand-700">Next shift</p>
              <div className="mt-1 flex flex-wrap items-center gap-3">
                <p className="text-lg font-semibold text-ink">{dayjs(next.date).format('dddd, DD MMM')}</p>
                <ShiftChip shift={next.shift} code={next.shift_code} />
                <span className="text-sm text-ink-muted">{next.department_name}</span>
              </div>
            </Card>
          )}
          {items.length === 0 ? (
            <Card>
              <EmptyState title="No upcoming shifts" description="Shifts appear here once your department's roster is published." icon={CalendarDays} />
            </Card>
          ) : (
            <Card padded={false}>
              <ul className="divide-y divide-slate-100">
                {items.map((s) => (
                  <li key={s.id} className={cn('flex flex-wrap items-center justify-between gap-3 px-4 py-3', s.date === today && 'bg-brand-50/40')}>
                    <div className="flex items-center gap-4">
                      <div className="w-14 text-center">
                        <p className="text-xs uppercase text-ink-muted">{dayjs(s.date).format('ddd')}</p>
                        <p className="text-lg font-semibold text-ink">{dayjs(s.date).format('DD')}</p>
                        <p className="text-[11px] text-ink-muted">{dayjs(s.date).format('MMM')}</p>
                      </div>
                      <div>
                        <div className="flex items-center gap-2">
                          <ShiftChip shift={s.shift} code={s.shift_code} compact />
                          <span className="text-sm font-medium text-ink">{s.shift?.name}</span>
                          {s.source === 'swap' && <Badge tone="teal">Swapped</Badge>}
                          {s.source === 'open_shift' && <Badge tone="blue">Picked up</Badge>}
                        </div>
                        <p className="mt-0.5 text-xs text-ink-muted">
                          {shiftTime(s.shift)}
                          {s.shift?.crosses_midnight && ' (ends next day)'} · {s.shift?.hours} h · {s.department_name}
                        </p>
                      </div>
                    </div>
                    {can('self.swap.request') && s.date > today && (
                      <Button size="sm" variant="outline" icon={<ArrowLeftRight className="h-3.5 w-3.5" />} onClick={() => setSwapFor(s)}>
                        Request swap
                      </Button>
                    )}
                  </li>
                ))}
              </ul>
            </Card>
          )}
        </>
      )}
      {q.data && mode === 'week' && (
        <>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-7">
            {Array.from({ length: 7 }).map((_, i) => {
              const d = dayjs(weekStart).add(i, 'day').format('YYYY-MM-DD');
              const day = items.filter((s) => s.date === d);
              return (
                <div key={d} className={cn('min-h-[120px] rounded-xl border bg-white p-2', d === today ? 'border-brand-300 ring-2 ring-brand-500/20' : 'border-slate-200')}>
                  <p className="text-xs font-semibold text-ink-soft">
                    {dayjs(d).format('ddd')} <span className="font-normal text-ink-muted">{dayjs(d).format('DD MMM')}</span>
                  </p>
                  <div className="mt-2 space-y-1.5">
                    {day.length === 0 && <p className="text-xs text-ink-muted">Off</p>}
                    {day.map((s) => (
                      <div key={s.id} className="space-y-0.5">
                        <ShiftChip shift={s.shift} code={s.shift_code} compact />
                        <p className="text-[11px] text-ink-muted">{shiftTime(s.shift)}</p>
                      </div>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>
          <p className="mt-3 text-xs text-ink-muted">
            {items.length} shift(s) · {totalHours} rostered hours this week
          </p>
        </>
      )}
      <SwapRequestModal shift={swapFor} onClose={() => setSwapFor(null)} />
    </div>
  );
}

function SwapRequestModal({ shift, onClose }: { shift: MyShift | null; onClose: () => void }) {
  const { user } = usePermissions();
  const today = dayjs().add(1, 'day').format('YYYY-MM-DD');
  const team = useTeamRoster(today, dayjs().add(28, 'day').format('YYYY-MM-DD'), !!shift);
  const shifts = useShifts();
  const req = useRequestSwap();
  const [colleague, setColleague] = useState('');
  const [target, setTarget] = useState('');
  const [reason, setReason] = useState('');
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    if (shift) {
      setColleague('');
      setTarget('');
      setReason('');
      setErr(null);
    }
  }, [shift]);
  const others = (team.data?.assignments ?? []).filter((a) => a.employee_id !== user?.employee_id);
  const colleagues = useMemo(() => {
    const m = new Map<string, string>();
    others.forEach((a) => a.employee && m.set(a.employee_id, a.employee.name));
    return Array.from(m.entries()).map(([value, label]) => ({ value, label }));
  }, [others]);
  const theirShifts = others.filter((a) => a.employee_id === colleague).sort((a, b) => a.date.localeCompare(b.date));
  const shiftBy = (c: string) => shifts.data?.find((s) => s.code === c);
  const submit = () => {
    if (!shift) return;
    setErr(null);
    req.mutate({ from_assignment_id: shift.id, to_assignment_id: target, reason }, { onSuccess: onClose, onError: (e) => setErr(apiErrorMessage(e)) });
  };
  return (
    <Modal
      open={!!shift}
      onClose={onClose}
      title="Request shift swap"
      description="Your colleague accepts first, then your manager approves. Rest and coverage rules are checked at each step."
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={submit} loading={req.isPending} disabled={!target}>
            Send request
          </Button>
        </>
      }
    >
      {shift && (
        <div className="space-y-4">
          <div className="rounded-lg bg-slate-50 p-3 text-sm">
            <p className="text-xs text-ink-muted">Your shift</p>
            <div className="mt-1 flex items-center gap-2">
              <ShiftChip shift={shift.shift} code={shift.shift_code} />
              <span className="font-medium">{dayjs(shift.date).format('ddd DD MMM')}</span>
            </div>
          </div>
          {err && <Alert tone="red" title="Swap not possible">{err}</Alert>}
          <Field label="Colleague" required>
            <Select
              value={colleague}
              onChange={(e) => {
                setColleague(e.target.value);
                setTarget('');
              }}
              options={colleagues}
              placeholder={team.isLoading ? 'Loading team roster…' : colleagues.length ? 'Select colleague' : 'No colleagues with published shifts'}
            />
          </Field>
          {colleague && (
            <Field label="Their shift you will take" required>
              {theirShifts.length === 0 ? (
                <p className="text-sm text-ink-muted">No upcoming published shifts.</p>
              ) : (
                <div className="grid max-h-56 gap-1.5 overflow-y-auto">
                  {theirShifts.map((a) => (
                    <label key={a.id} className={cn('flex cursor-pointer items-center justify-between rounded-lg border px-3 py-2 text-sm', target === a.id ? 'border-brand-500 bg-brand-50' : 'border-slate-200 hover:border-slate-300')}>
                      <span className="flex items-center gap-2">
                        <input type="radio" name="target" checked={target === a.id} onChange={() => setTarget(a.id)} className="text-brand-600" />
                        {dayjs(a.date).format('ddd DD MMM')}
                      </span>
                      <ShiftChip shift={shiftBy(a.shift_code)} code={a.shift_code} />
                    </label>
                  ))}
                </div>
              )}
            </Field>
          )}
          <Field label="Reason">
            <Textarea rows={2} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Optional — visible to your colleague and manager" />
          </Field>
        </div>
      )}
    </Modal>
  );
}

/* ---------------- Swaps ---------------- */
function MySwapsTab() {
  const { user } = usePermissions();
  const q = useSwaps('mine');
  const shifts = useShifts();
  const act = useSwapAction();
  const [confirm, setConfirm] = useState<{ s: SwapView; action: 'accept' | 'decline' | 'cancel' } | null>(null);
  const shiftBy = (c: string) => shifts.data?.find((s) => s.code === c);
  if (q.isLoading) return <Skeleton className="h-48 w-full" />;
  if (q.isError) return <ErrorState message={apiErrorMessage(q.error)} onRetry={() => q.refetch()} />;
  const list = q.data ?? [];
  if (!list.length)
    return (
      <Card>
        <EmptyState title="No swap requests" description='Use "Request swap" on one of your upcoming shifts.' icon={ArrowLeftRight} />
      </Card>
    );
  return (
    <>
      <div className="space-y-3">
        {list.map((s) => {
          const incoming = s.to_emp === user?.employee_id;
          const other = incoming ? s.from_employee : s.to_employee;
          return (
            <Card key={s.id}>
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="flex items-start gap-3">
                  <Avatar name={other?.name} />
                  <div>
                    <p className="text-sm font-medium text-ink">{incoming ? `${other?.name} wants to swap with you` : `You asked ${other?.name}`}</p>
                    <div className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-ink-soft">
                      <span>{incoming ? 'You take' : 'You give'}</span>
                      <ShiftChip shift={shiftBy(s.from_shift)} code={s.from_shift} compact />
                      <span>{dayjs(s.from_date).format('ddd DD MMM')}</span>
                      <ArrowLeftRight className="h-3 w-3" aria-hidden />
                      <span>{incoming ? 'you give' : 'you take'}</span>
                      <ShiftChip shift={shiftBy(s.to_shift)} code={s.to_shift} compact />
                      <span>{dayjs(s.to_date).format('ddd DD MMM')}</span>
                    </div>
                    {s.reason && <p className="mt-1 text-xs text-ink-muted">“{s.reason}”</p>}
                    {s.decision_comment && <p className="mt-1 text-xs text-red-700">{s.decision_comment}</p>}
                    {s.validation.length > 0 && ['requested', 'accepted'].includes(s.status) && <p className="mt-1 text-xs text-red-700">Rule check: {s.validation[0]!.message}</p>}
                    <p className="mt-1 text-[11px] text-ink-muted">{fromNow(s.created_at)}</p>
                  </div>
                </div>
                <div className="flex flex-col items-end gap-2">
                  <StatusBadge status={s.status} label={SWAP_LABEL[s.status]} />
                  <div className="flex gap-1">
                    {incoming && s.status === 'requested' && (
                      <>
                        <Button size="sm" variant="success" onClick={() => setConfirm({ s, action: 'accept' })}>
                          Accept
                        </Button>
                        <Button size="sm" variant="outline" onClick={() => setConfirm({ s, action: 'decline' })}>
                          Decline
                        </Button>
                      </>
                    )}
                    {!incoming && ['requested', 'accepted'].includes(s.status) && (
                      <Button size="sm" variant="ghost" onClick={() => setConfirm({ s, action: 'cancel' })}>
                        Withdraw
                      </Button>
                    )}
                  </div>
                </div>
              </div>
            </Card>
          );
        })}
      </div>
      <ConfirmDialog
        open={!!confirm}
        onClose={() => setConfirm(null)}
        loading={act.isPending}
        tone={confirm?.action === 'accept' ? 'success' : 'danger'}
        requireReason={confirm?.action === 'decline'}
        title={confirm?.action === 'accept' ? 'Accept this swap?' : confirm?.action === 'decline' ? 'Decline this swap?' : 'Withdraw swap request?'}
        message={confirm?.action === 'accept' ? 'Your manager will be asked to approve. Your roster only changes after approval.' : confirm?.action === 'decline' ? 'Your colleague will be told you declined.' : 'The request will be cancelled.'}
        confirmLabel={confirm?.action === 'accept' ? 'Accept' : confirm?.action === 'decline' ? 'Decline' : 'Withdraw'}
        onConfirm={(reason) => confirm && act.mutate({ id: confirm.s.id, action: confirm.action, reason }, { onSuccess: () => setConfirm(null) })}
      />
    </>
  );
}

/* ---------------- Open shifts ---------------- */
function MyOpenShiftsTab() {
  const { user } = usePermissions();
  const q = useOpenShifts('mine');
  const shifts = useShifts();
  const act = useOpenShiftAction();
  const [confirm, setConfirm] = useState<{ id: string; action: 'volunteer' | 'withdraw'; label: string } | null>(null);
  const shiftBy = (c: string) => shifts.data?.find((s) => s.code === c);
  if (q.isLoading) return <Skeleton className="h-48 w-full" />;
  if (q.isError) return <ErrorState message={apiErrorMessage(q.error)} onRetry={() => q.refetch()} />;
  if (!q.data?.length)
    return (
      <Card>
        <EmptyState title="No open shifts for you right now" description="When your department publishes a shift that needs cover and you are eligible, it appears here." icon={Megaphone} />
      </Card>
    );
  return (
    <>
      <div className="grid gap-3 md:grid-cols-2">
        {q.data.map((o) => {
          const filledByMe = o.filled_by === user?.employee_id;
          const label = `${o.shift_code} on ${dayjs(o.date).format('ddd DD MMM')}`;
          return (
            <Card key={o.id}>
              <div className="flex items-start justify-between gap-2">
                <div>
                  <p className="text-sm font-semibold text-ink">{dayjs(o.date).format('dddd, DD MMM')}</p>
                  <div className="mt-1 flex items-center gap-2">
                    <ShiftChip shift={shiftBy(o.shift_code)} code={o.shift_code} />
                    <span className="text-xs text-ink-muted">{o.department_name}</span>
                  </div>
                  {o.note && <p className="mt-2 text-xs text-ink-soft">{o.note}</p>}
                </div>
                {filledByMe ? <StatusBadge status="confirmed" label="You're rostered" /> : o.status !== 'open' ? <StatusBadge status={o.status} /> : o.i_volunteered ? <StatusBadge status="pending" label="Volunteered" /> : null}
              </div>
              {o.status === 'open' && (
                <div className="mt-3 flex justify-end">
                  {o.i_volunteered ? (
                    <Button size="sm" variant="outline" onClick={() => setConfirm({ id: o.id, action: 'withdraw', label })}>
                      Withdraw
                    </Button>
                  ) : (
                    <Button size="sm" onClick={() => setConfirm({ id: o.id, action: 'volunteer', label })}>
                      Volunteer
                    </Button>
                  )}
                </div>
              )}
            </Card>
          );
        })}
      </div>
      <ConfirmDialog
        open={!!confirm}
        onClose={() => setConfirm(null)}
        loading={act.isPending}
        title={confirm?.action === 'volunteer' ? `Volunteer for ${confirm.label}?` : 'Withdraw your volunteer?'}
        message={confirm?.action === 'volunteer' ? 'Your manager confirms one volunteer. Rest and hour rules are checked before you are added.' : undefined}
        confirmLabel={confirm?.action === 'volunteer' ? 'Volunteer' : 'Withdraw'}
        onConfirm={() => confirm && act.mutate({ id: confirm.id, action: confirm.action }, { onSuccess: () => setConfirm(null) })}
      />
    </>
  );
}

/* ---------------- On-call ---------------- */
function MyOnCallTab() {
  const q = useOnCall('mine');
  if (q.isLoading) return <Skeleton className="h-40 w-full" />;
  if (q.isError) return <ErrorState message={apiErrorMessage(q.error)} onRetry={() => q.refetch()} />;
  if (!q.data?.length)
    return (
      <Card>
        <EmptyState title="No on-call duty scheduled" icon={PhoneCall} />
      </Card>
    );
  const now = new Date().toISOString();
  return (
    <Card padded={false}>
      <ul className="divide-y divide-slate-100">
        {q.data.map((o) => (
          <li key={o.id} className={cn('flex flex-wrap items-center justify-between gap-3 px-4 py-3', o.end < now && 'opacity-60')}>
            <div className="flex items-center gap-3">
              <span className="rounded-lg bg-violet-50 p-2 text-violet-700">
                <PhoneCall className="h-4 w-4" aria-hidden />
              </span>
              <div>
                <p className="text-sm font-medium text-ink">
                  {formatDateTime(o.start)} → {formatDateTime(o.end)}
                </p>
                <p className="text-xs text-ink-muted">
                  {o.department_name}
                  {o.note ? ` · ${o.note}` : ''}
                </p>
              </div>
            </div>
            <StatusBadge status={o.status} label={o.status === 'called_in' ? 'Called in' : undefined} />
          </li>
        ))}
      </ul>
    </Card>
  );
}
