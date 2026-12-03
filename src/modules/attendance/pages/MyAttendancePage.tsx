import { useState } from 'react';
import { CalendarCheck2, ChevronLeft, ChevronRight, Clock, FilePen, Timer, UserX } from 'lucide-react';
import { Button, Card, CardHeader, ConfirmDialog, DataTable, EmptyState, ErrorState, PageHeader, Skeleton, StatCard, StatusBadge, Tabs, type Column } from '@/components/ui';
import { Can } from '@/auth/guards';
import { apiErrorMessage } from '@/lib/http';
import { cn, dayjs, formatDateTime, formatTime } from '@/lib/utils';
import { useCancelRegularization, useMyAttendance, useMyRegularizations, useMyToday } from '../api';
import { DAILY_CELL, DAILY_STATUS_LABEL, REG_TYPE_LABEL, fmtMinutes } from '../constants';
import { DayDetailDrawer } from '../components/DayDetailDrawer';
import { RegularizationForm } from '../components/RegularizationForm';
import { PunchList } from '../components/shared';
import { WebPunchCard } from '../components/WebPunchCard';
import { fmtBizDate, monthEnd, monthStart, orgToday } from '../time';
import type { DailyRecord, Regularization } from '../types';

export default function MyAttendancePage() {
  const [tab, setTab] = useState('today');
  const [regOpen, setRegOpen] = useState(false);
  return (
    <div>
      <PageHeader
        title="My attendance"
        subtitle="Punch in/out, see your monthly record and request corrections."
        actions={
          <Can permission="self.regularization.create">
            <Button variant="outline" icon={<FilePen className="h-4 w-4" />} onClick={() => setRegOpen(true)}>
              Request regularisation
            </Button>
          </Can>
        }
      />
      <Tabs className="mb-5" value={tab} onChange={setTab} tabs={[{ key: 'today', label: 'Today' }, { key: 'month', label: 'Monthly record' }, { key: 'requests', label: 'My regularisations' }]} />
      {tab === 'today' ? <Today /> : tab === 'month' ? <Month /> : <Requests onNew={() => setRegOpen(true)} />}
      <RegularizationForm open={regOpen} onClose={() => setRegOpen(false)} />
    </div>
  );
}

function Today() {
  const today = useMyToday();
  if (today.isError) return <Card><ErrorState message={apiErrorMessage(today.error)} onRetry={() => today.refetch()} /></Card>;
  return (
    <div className="grid gap-4 xl:grid-cols-[1fr_380px]">
      <WebPunchCard today={today.data} loading={today.isLoading} />
      <Card>
        <CardHeader title="Today's punches" subtitle={today.data ? fmtBizDate(today.data.work_date) : undefined} />
        {today.isLoading ? <Skeleton className="h-32 w-full" /> : <PunchList events={today.data?.events ?? []} emptyText="No punches yet today." />}
      </Card>
    </div>
  );
}

function Month() {
  const [anchor, setAnchor] = useState(monthStart(orgToday()));
  const [day, setDay] = useState<string | null>(null);
  const q = useMyAttendance({ from: anchor, to: monthEnd(anchor) });
  const isCurrent = anchor === monthStart(orgToday());
  const move = (n: number) => setAnchor(dayjs.utc(anchor).add(n, 'month').format('YYYY-MM-DD'));
  const s = q.data?.summary;

  const first = dayjs.utc(anchor);
  const lead = (first.day() + 6) % 7; // Monday-first grid
  const byDate = new Map((q.data?.days ?? []).map((d) => [d.work_date, d] as const));
  const cells: (string | null)[] = [...Array(lead).fill(null), ...Array.from({ length: first.daysInMonth() }, (_, i) => first.add(i, 'day').format('YYYY-MM-DD'))];

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Button variant="outline" size="icon" onClick={() => move(-1)} aria-label="Previous month">
            <ChevronLeft className="h-4 w-4" />
          </Button>
          <h2 className="min-w-[140px] text-center text-base font-semibold text-ink">{first.format('MMMM YYYY')}</h2>
          <Button variant="outline" size="icon" onClick={() => move(1)} disabled={isCurrent} aria-label="Next month">
            <ChevronRight className="h-4 w-4" />
          </Button>
        </div>
        {q.data && (
          <p className="text-xs text-ink-muted">
            Regularisations this month: {q.data.regularizations_this_month} / {q.data.regularization_limit}
          </p>
        )}
      </div>

      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        {!s ? (
          Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-[84px]" />)
        ) : (
          <>
            <StatCard label="Days present" value={s.present + s.half_day * 0.5} hint={`${s.half_day} half day(s)`} icon={CalendarCheck2} tone="green" />
            <StatCard label="Absent (LOP)" value={s.absent} hint={`${s.on_leave} on leave · ${s.weekly_off} weekly off`} icon={UserX} tone="red" />
            <StatCard label="Late arrivals" value={s.late} hint={`${fmtMinutes(s.late_minutes)} total late`} icon={Clock} tone="amber" />
            <StatCard label="Overtime" value={`${s.ot_hours} h`} hint={`${s.ot_pending_hours} h pending approval · ${s.worked_hours} h worked`} icon={Timer} tone="blue" />
          </>
        )}
      </div>

      <Card padded={false} className="p-3">
        {q.isLoading ? (
          <Skeleton className="h-96 w-full" />
        ) : q.isError ? (
          <ErrorState message={apiErrorMessage(q.error)} onRetry={() => q.refetch()} />
        ) : (
          <>
            <div className="grid grid-cols-7 gap-1.5 text-center text-xs font-medium text-ink-muted">
              {['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((d) => (
                <div key={d} className="py-1">
                  {d}
                </div>
              ))}
            </div>
            <div className="grid grid-cols-7 gap-1.5">
              {cells.map((date, i) => (date ? <DayCell key={date} rec={byDate.get(date)} date={date} onClick={() => setDay(date)} /> : <div key={`e${i}`} />))}
            </div>
            <div className="mt-3 flex flex-wrap gap-3 text-xs text-ink-muted">
              {(['present', 'late', 'half_day', 'absent', 'on_leave', 'weekly_off'] as const).map((k) => (
                <span key={k} className="inline-flex items-center gap-1">
                  <span className={cn('inline-flex h-5 w-7 items-center justify-center rounded text-[10px] font-semibold', DAILY_CELL[k].cls)}>{DAILY_CELL[k].code}</span>
                  {DAILY_STATUS_LABEL[k]}
                </span>
              ))}
            </div>
          </>
        )}
      </Card>
      <DayDetailDrawer employeeId={day ? 'me' : null} date={day} onClose={() => setDay(null)} selfView />
    </div>
  );
}

function DayCell({ rec, date, onClick }: { rec?: DailyRecord; date: string; onClick: () => void }) {
  const today = orgToday();
  const future = date > today;
  const meta = rec ? DAILY_CELL[rec.status] : null;
  const warn = rec?.flags.some((f) => ['missing_out', 'flagged_pending'].includes(f));
  return (
    <button
      onClick={onClick}
      disabled={future}
      className={cn('flex min-h-[78px] flex-col rounded-lg border p-1.5 text-left transition', date === today ? 'border-brand-500 ring-1 ring-brand-500/30' : 'border-slate-200', future ? 'cursor-default bg-slate-50/50 opacity-60' : 'hover:border-brand-300')}
      aria-label={`${fmtBizDate(date)}: ${rec ? DAILY_STATUS_LABEL[rec.status] : 'no record'}`}
    >
      <div className="flex items-center justify-between">
        <span className="text-xs font-semibold text-ink">{dayjs.utc(date).date()}</span>
        {meta && !future && <span className={cn('rounded px-1 text-[10px] font-semibold', meta.cls)}>{meta.code}</span>}
      </div>
      {rec && !future && (rec.first_in || rec.last_out) && (
        <span className="mt-auto text-[10px] leading-tight text-ink-muted">
          {rec.first_in ? formatTime(rec.first_in) : '—'}
          <br />
          {rec.last_out ? formatTime(rec.last_out) : rec.status === 'in_progress' ? 'on duty' : '—'}
        </span>
      )}
      {warn && <span className="mt-0.5 text-[10px] font-medium text-red-600">needs action</span>}
      {rec?.regularized && <span className="mt-0.5 text-[10px] text-emerald-700">regularised</span>}
    </button>
  );
}

function Requests({ onNew }: { onNew: () => void }) {
  const [page, setPage] = useState(1);
  const list = useMyRegularizations({ status: 'all', page });
  const [withdraw, setWithdraw] = useState<Regularization | null>(null);
  const cancel = useCancelRegularization();
  const columns: Column<Regularization>[] = [
    { key: 'date', header: 'Work date', cell: (r) => fmtBizDate(r.work_date, 'ddd, DD MMM YYYY') },
    { key: 'type', header: 'Request', cell: (r) => REG_TYPE_LABEL[r.type] },
    { key: 'times', header: 'Requested', cell: (r) => <span className="text-xs">{r.requested_in ? formatTime(r.requested_in) : '—'} – {r.requested_out ? formatTime(r.requested_out) : '—'}</span> },
    { key: 'appr', header: 'Approver', cell: (r) => r.approver?.name ?? 'HR' },
    { key: 'st', header: 'Status', cell: (r) => <div><StatusBadge status={r.status} label={r.status === 'cancelled' ? 'Withdrawn' : undefined} />{r.decision_reason && <p className="mt-0.5 max-w-[220px] text-xs text-ink-muted">“{r.decision_reason}”</p>}</div> },
    { key: 'raised', header: 'Raised', cell: (r) => <span className="text-xs">{formatDateTime(r.created_at)}{r.on_behalf && r.raised_by ? ` by ${r.raised_by.name}` : ''}</span> },
    { key: 'act', header: '', align: 'right', cell: (r) => (r.status === 'pending' ? <Button size="sm" variant="ghost" onClick={() => setWithdraw(r)}>Withdraw</Button> : null) },
  ];
  return (
    <>
      <DataTable
        columns={columns}
        rows={list.data?.items}
        rowKey={(r) => r.id}
        loading={list.isLoading}
        error={list.isError ? apiErrorMessage(list.error) : null}
        onRetry={() => list.refetch()}
        page={page}
        pageSize={list.data?.page_size}
        total={list.data?.total}
        onPageChange={setPage}
        empty={<EmptyState title="No regularisation requests" description="Missed a punch? Raise a request and your manager will review it." action={<Can permission="self.regularization.create"><Button onClick={onNew}>Request regularisation</Button></Can>} />}
      />
      <ConfirmDialog
        open={!!withdraw}
        onClose={() => setWithdraw(null)}
        loading={cancel.isPending}
        tone="danger"
        title="Withdraw this request?"
        message={withdraw ? `${REG_TYPE_LABEL[withdraw.type]} for ${fmtBizDate(withdraw.work_date)} will be withdrawn and removed from your approver's inbox.` : ''}
        confirmLabel="Withdraw"
        onConfirm={() => withdraw && cancel.mutate(withdraw.id, { onSuccess: () => setWithdraw(null) })}
      />
    </>
  );
}
