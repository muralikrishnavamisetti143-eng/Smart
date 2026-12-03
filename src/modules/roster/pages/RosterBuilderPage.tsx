import { Fragment, useCallback, useMemo, useState, type KeyboardEvent } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { AlertTriangle, ArrowLeft, Ban, CalendarCheck, Lock, Moon, Send, Wand2, XCircle } from 'lucide-react';
import { Alert, Avatar, Badge, Button, Card, CardHeader, ConfirmDialog, EmptyState, ErrorState, PageHeader, Skeleton, StatusBadge, Timeline } from '@/components/ui';
import { apiErrorMessage } from '@/lib/http';
import { cn, dayjs, fromNow } from '@/lib/utils';
import { assignShift, removeAssignment, rk, ruleErrorInfo, useRoster } from '../api';
import { CellPopover } from '../components/CellPopover';
import { GenerateModal } from '../components/GenerateModal';
import { PublishModal } from '../components/PublishModal';
import { CoverageBadge, RULE_LABELS, SHIFT_STYLE, ShiftChip } from '../components/ShiftBits';
import type { AssignInput, Assignment, RosterDetail, RuleIssue } from '../types';

type PendingOverride = { input: AssignInput; message: string };

export function RosterBuilderPage() {
  const { id = '' } = useParams();
  const q = useRoster(id);
  if (q.isLoading)
    return (
      <div className="space-y-4">
        <Skeleton className="h-8 w-72" />
        <Skeleton className="h-96 w-full" />
      </div>
    );
  if (q.isError) return <ErrorState message={apiErrorMessage(q.error)} onRetry={() => q.refetch()} />;
  if (!q.data) return <EmptyState title="Roster not found" />;
  return <Builder detail={q.data} refetching={q.isFetching} />;
}

function Builder({ detail, refetching }: { detail: RosterDetail; refetching: boolean }) {
  const qc = useQueryClient();
  const { roster, dates, staff, shifts, assignments, coverage, issues } = detail;
  const [popover, setPopover] = useState<{ staffId: string; date: string; rect: DOMRect } | null>(null);
  const [busy, setBusy] = useState(false);
  const [ack, setAck] = useState(false);
  const [pendingEdit, setPendingEdit] = useState<(() => void) | null>(null);
  const [override, setOverride] = useState<PendingOverride | null>(null);
  const [showGen, setShowGen] = useState(false);
  const [showPub, setShowPub] = useState(false);

  const shiftBy = useMemo(() => new Map(shifts.map((s) => [s.code, s])), [shifts]);
  const cellMap = useMemo(() => {
    const m = new Map<string, Assignment[]>();
    assignments.forEach((a) => m.set(`${a.employee_id}|${a.date}`, [...(m.get(`${a.employee_id}|${a.date}`) ?? []), a]));
    return m;
  }, [assignments]);
  const issueMap = useMemo(() => {
    const m = new Map<string, RuleIssue[]>();
    issues.filter((i) => i.employee_id && i.date).forEach((i) => m.set(`${i.employee_id}|${i.date}`, [...(m.get(`${i.employee_id}|${i.date}`) ?? []), i]));
    return m;
  }, [issues]);
  const covCodes = useMemo(() => Array.from(new Set(coverage.map((c) => c.shift_code))).sort((a, b) => (shiftBy.get(a)?.start ?? '').localeCompare(shiftBy.get(b)?.start ?? '')), [coverage, shiftBy]);
  const covMap = useMemo(() => new Map(coverage.map((c) => [`${c.shift_code}|${c.date}`, c])), [coverage]);
  const holidayMap = useMemo(() => new Map(detail.holidays.map((h) => [h.date, h.name])), [detail.holidays]);
  const blockers = issues.filter((i) => i.severity === 'blocker' && !i.overridden);
  const warnings = issues.filter((i) => i.severity === 'warning' || i.overridden);
  const published = roster.status === 'published';
  const editable = detail.can_edit;

  const refresh = useCallback(() => {
    void qc.invalidateQueries({ queryKey: rk.roster(roster.id) });
    void qc.invalidateQueries({ queryKey: rk.rosters });
  }, [qc, roster.id]);

  /** Run an edit; on a published roster the first edit asks for confirmation (tracked change). */
  const guarded = (fn: (acknowledged: boolean) => void) => {
    if (published && !ack) {
      setPendingEdit(() => () => {
        setAck(true);
        fn(true);
      });
      return;
    }
    fn(ack);
  };

  const doAssign = (input: AssignInput, acknowledged: boolean) => {
    setBusy(true);
    assignShift(roster.id, { ...input, acknowledge_published: acknowledged || undefined })
      .then((res) => {
        toast.success(`${input.shift_code} assigned${res.assignment.override_reason ? ' (override recorded)' : ''}`);
        res.warnings.forEach((w) => toast.warning(w.message));
        setPopover(null);
        setOverride(null);
        refresh();
      })
      .catch((e) => {
        const info = ruleErrorInfo(e);
        if (info.overridable && detail.can_override && !input.override_reason) {
          setPopover(null);
          setOverride({ input, message: info.message ?? 'Rule violation' });
        } else if (info.code === 'ROSTER_LOCKED') {
          setAck(false);
          toast.error(info.message);
        } else toast.error(`${info.code && RULE_LABELS[info.code] ? `${RULE_LABELS[info.code]}: ` : ''}${info.message ?? apiErrorMessage(e)}`);
      })
      .finally(() => setBusy(false));
  };

  const doClear = (a: Assignment, acknowledged: boolean) => {
    setBusy(true);
    removeAssignment(roster.id, a.id, acknowledged)
      .then((res) => {
        toast.success(`${a.shift_code} cleared`);
        res.warnings.forEach((w) => toast.warning(`Coverage warning — ${w.message}`));
        setPopover(null);
        refresh();
      })
      .catch((e) => toast.error(apiErrorMessage(e)))
      .finally(() => setBusy(false));
  };

  const onKeyNav = (e: KeyboardEvent<HTMLTableElement>) => {
    const t = e.target as HTMLElement;
    const r = Number(t.dataset.r);
    const c = Number(t.dataset.c);
    if (Number.isNaN(r) || Number.isNaN(c)) return;
    const d = { ArrowRight: [0, 1], ArrowLeft: [0, -1], ArrowDown: [1, 0], ArrowUp: [-1, 0] }[e.key];
    if (!d) return;
    e.preventDefault();
    (e.currentTarget.querySelector(`[data-r="${r + d[0]!}"][data-c="${c + d[1]!}"]`) as HTMLElement | null)?.focus();
  };

  const popStaff = popover ? staff.find((s) => s.employee.id === popover.staffId) : undefined;
  const today = dayjs().format('YYYY-MM-DD');

  return (
    <div>
      <PageHeader
        breadcrumbs={
          <Link to="/roster" className="inline-flex items-center gap-1 hover:text-ink">
            <ArrowLeft className="h-3 w-3" /> Rosters
          </Link>
        }
        title={`${roster.department_name} roster`}
        subtitle={
          <span className="inline-flex flex-wrap items-center gap-2">
            {dayjs(roster.start_date).format('DD MMM')} – {dayjs(roster.end_date).format('DD MMM YYYY')}
            <StatusBadge status={roster.status} />
            {published && (
              <Badge tone="purple" icon={<Lock className="h-3 w-3" />}>
                Locked · edits are tracked
              </Badge>
            )}
            <span className="text-xs text-ink-muted">v{roster.version}</span>
            {refetching && <span className="text-xs text-ink-muted">Updating…</span>}
          </span>
        }
        actions={
          <>
            {editable && !published && (
              <Button variant="outline" icon={<Wand2 className="h-4 w-4" />} onClick={() => setShowGen(true)}>
                Auto-schedule / rotation
              </Button>
            )}
            {detail.can_publish && (
              <Button icon={published ? <Send className="h-4 w-4" /> : <CalendarCheck className="h-4 w-4" />} onClick={() => setShowPub(true)}>
                {published ? 'Re-publish' : 'Validate & publish'}
              </Button>
            )}
          </>
        }
      />

      {roster.override_reason && (
        <Alert tone="amber" className="mb-4" title="Published with a rule override">
          {roster.override_reason}
        </Alert>
      )}
      {!editable && (
        <Alert tone="blue" className="mb-4">
          You can view this roster but not edit it.
        </Alert>
      )}

      <div className="mb-3 flex flex-wrap items-center gap-2 text-xs text-ink-muted">
        <span className="font-medium text-ink-soft">Legend:</span>
        {Object.entries(SHIFT_STYLE).map(([k, v]) => {
          const Icon = v.icon;
          return (
            <span key={k} className={cn('inline-flex items-center gap-1 rounded px-1.5 py-0.5 ring-1 ring-inset', v.cls)}>
              <Icon className="h-3 w-3" aria-hidden /> {v.label}
            </span>
          );
        })}
        <Badge tone="purple">Leave</Badge>
        <Badge tone="red" icon={<Ban className="h-3 w-3" />}>
          Blocked
        </Badge>
      </div>

      <Card padded={false} className="mb-5 overflow-hidden">
        <div className="overflow-x-auto">
          <table className="min-w-full border-separate border-spacing-0 text-sm" onKeyDown={onKeyNav} aria-label="Roster grid">
            <thead>
              <tr className="bg-slate-50">
                <th scope="col" className="sticky left-0 z-10 min-w-[220px] border-b border-r border-slate-200 bg-slate-50 px-3 py-2 text-left text-xs font-semibold uppercase text-ink-muted">
                  Staff ({staff.length})
                </th>
                {dates.map((d) => (
                  <th key={d} scope="col" className={cn('min-w-[78px] border-b border-slate-200 px-1.5 py-2 text-center text-xs font-semibold', d === today ? 'bg-brand-50 text-brand-700' : dayjs(d).day() % 6 === 0 ? 'bg-slate-100 text-ink-soft' : 'text-ink-soft')}>
                    <div>{dayjs(d).format('ddd')}</div>
                    <div className="text-[11px] font-normal">{dayjs(d).format('DD MMM')}</div>
                    {holidayMap.get(d) && (
                      <div className="mt-0.5 truncate text-[10px] font-medium text-violet-700" title={holidayMap.get(d)}>
                        {holidayMap.get(d)}
                      </div>
                    )}
                  </th>
                ))}
                <th scope="col" className="border-b border-l border-slate-200 px-2 py-2 text-center text-xs font-semibold text-ink-muted" title="Night shifts this period">
                  <Moon className="mx-auto h-3.5 w-3.5" aria-label="Nights" />
                </th>
                <th scope="col" className="border-b border-slate-200 px-2 py-2 text-center text-xs font-semibold text-ink-muted">Hrs</th>
                <th scope="col" className="border-b border-slate-200 px-2 py-2 text-center text-xs font-semibold text-ink-muted" title="Weekend shifts">
                  Wknd
                </th>
              </tr>
            </thead>
            <tbody>
              {staff.length === 0 && (
                <tr>
                  <td colSpan={dates.length + 4}>
                    <EmptyState title="No staff in this department" description="Add employees to the department in Core HR to roster them." />
                  </td>
                </tr>
              )}
              {staff.map((s, r) => (
                <tr key={s.employee.id} className="group">
                  <th scope="row" className="sticky left-0 z-10 border-b border-r border-slate-200 bg-white px-3 py-2 text-left font-normal group-hover:bg-slate-50">
                    <div className="flex items-center gap-2">
                      <Avatar name={s.employee.name} size="sm" />
                      <div className="min-w-0">
                        <p className="truncate text-sm font-medium text-ink">{s.employee.name}</p>
                        <p className="truncate text-[11px] text-ink-muted">{s.employee.designation}</p>
                        {s.blocked && (
                          <Badge tone="red" icon={<Ban className="h-3 w-3" />} className="mt-0.5" >
                            <span title={s.blocked_reason ?? ''}>Blocked</span>
                          </Badge>
                        )}
                      </div>
                    </div>
                  </th>
                  {dates.map((d, c) => {
                    const items = cellMap.get(`${s.employee.id}|${d}`) ?? [];
                    const sched = items.filter((a) => a.status === 'scheduled');
                    const released = items.filter((a) => a.status === 'released');
                    const onLeave = s.leave_dates.includes(d);
                    const cellIssues = issueMap.get(`${s.employee.id}|${d}`) ?? [];
                    const hasBlocker = cellIssues.some((i) => i.severity === 'blocker' && !i.overridden);
                    const label = `${s.employee.name}, ${dayjs(d).format('ddd DD MMM')}: ${sched.map((a) => a.shift_code).join(', ') || (onLeave ? 'on leave' : 'off')}${cellIssues.length ? `. Issues: ${cellIssues.map((i) => i.message).join('; ')}` : ''}`;
                    return (
                      <td key={d} className={cn('border-b border-slate-100 p-1 text-center align-middle', s.blocked && 'bg-[repeating-linear-gradient(45deg,transparent,transparent_6px,rgba(239,68,68,0.06)_6px,rgba(239,68,68,0.06)_12px)]', d === today && 'bg-brand-50/40')}>
                        <button
                          data-r={r}
                          data-c={c}
                          aria-label={label}
                          title={cellIssues.map((i) => i.message).join('\n') || undefined}
                          disabled={!editable || busy}
                          onClick={(e) => setPopover({ staffId: s.employee.id, date: d, rect: e.currentTarget.getBoundingClientRect() })}
                          className={cn(
                            'relative flex min-h-[40px] w-full flex-col items-center justify-center gap-0.5 rounded-md px-0.5 py-1 transition focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500',
                            editable && 'hover:bg-slate-100',
                            hasBlocker && 'ring-2 ring-inset ring-red-400',
                            !hasBlocker && cellIssues.length > 0 && 'ring-1 ring-inset ring-amber-300',
                            popover?.staffId === s.employee.id && popover.date === d && 'ring-2 ring-brand-500',
                            'disabled:cursor-default',
                          )}
                        >
                          {sched.map((a) => (
                            <ShiftChip key={a.id} shift={shiftBy.get(a.shift_code)} code={a.shift_code} compact className={a.override_reason ? 'outline outline-1 outline-offset-1 outline-amber-400' : undefined} />
                          ))}
                          {sched.length === 0 && (onLeave || released.length > 0) && <Badge tone="purple">Leave</Badge>}
                          {sched.length === 0 && !onLeave && released.length === 0 && <span className="text-xs text-slate-300">—</span>}
                          {cellIssues.length > 0 && (
                            <span className="absolute right-0.5 top-0.5" aria-hidden>
                              {hasBlocker ? <XCircle className="h-3 w-3 text-red-500" /> : <AlertTriangle className="h-3 w-3 text-amber-500" />}
                            </span>
                          )}
                        </button>
                      </td>
                    );
                  })}
                  <td className={cn('border-b border-l border-slate-100 px-2 text-center text-xs font-semibold', s.stats.nights >= 4 ? 'text-amber-700' : 'text-ink-soft')}>{s.stats.nights}</td>
                  <td className="border-b border-slate-100 px-2 text-center text-xs text-ink-soft">{s.stats.hours}</td>
                  <td className="border-b border-slate-100 px-2 text-center text-xs text-ink-soft">{s.stats.weekends}</td>
                </tr>
              ))}
            </tbody>
            {covCodes.length > 0 && (
              <tfoot>
                <tr>
                  <th colSpan={dates.length + 4} scope="colgroup" className="border-b border-slate-200 bg-slate-50 px-3 py-1.5 text-left text-xs font-semibold uppercase text-ink-muted">
                    Coverage vs required (shifts with a coverage rule)
                  </th>
                </tr>
                {covCodes.map((code) => (
                  <Fragment key={code}>
                    <tr>
                      <th scope="row" className="sticky left-0 z-10 border-b border-r border-slate-200 bg-white px-3 py-1.5 text-left font-normal">
                        <ShiftChip shift={shiftBy.get(code)} code={code} />
                      </th>
                      {dates.map((d) => (
                        <td key={d} className="border-b border-slate-100 px-1 py-1.5 text-center">
                          <CoverageBadge cell={covMap.get(`${code}|${d}`)} showLabel={false} />
                        </td>
                      ))}
                      <td colSpan={3} className="border-b border-l border-slate-100" />
                    </tr>
                  </Fragment>
                ))}
              </tfoot>
            )}
          </table>
        </div>
      </Card>

      <div className="grid gap-5 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader
            title="Validation"
            subtitle="Server-checked on every change. Blockers must be fixed or overridden (with reason) before publishing."
            actions={
              <span className="flex gap-1">
                <Badge tone={blockers.length ? 'red' : 'green'}>{blockers.length} blocker(s)</Badge>
                <Badge tone={warnings.length ? 'amber' : 'gray'}>{warnings.length} warning(s)</Badge>
              </span>
            }
          />
          {issues.length === 0 ? (
            <EmptyState title="No issues" description="All coverage and fatigue rules pass." icon={CalendarCheck} />
          ) : (
            <ul className="max-h-80 divide-y divide-slate-100 overflow-y-auto text-sm">
              {[...blockers, ...warnings].map((i, idx) => (
                <li key={idx} className="flex items-start gap-2 py-2">
                  {i.severity === 'blocker' && !i.overridden ? <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-500" aria-hidden /> : <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-500" aria-hidden />}
                  <div className="min-w-0">
                    <p className="text-xs font-semibold text-ink">
                      {RULE_LABELS[i.code] ?? i.code}
                      {i.overridden && <span className="ml-1 font-normal text-amber-700">(overridden)</span>}
                      {!i.overridable && i.severity === 'blocker' && <span className="ml-1 font-normal text-ink-muted">· hard limit</span>}
                    </p>
                    <p className="text-xs text-ink-soft">{i.message}</p>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Card>
        <Card>
          <CardHeader title="Change log" subtitle={published ? 'Tracked changes since publishing' : 'Draft activity'} />
          <Timeline items={detail.changes.map((c) => ({ id: c.id, title: c.summary, meta: `${c.actor} · ${fromNow(c.at)}` }))} />
        </Card>
      </div>

      {popover && popStaff && (
        <CellPopover
          anchor={popover.rect}
          staff={popStaff}
          date={popover.date}
          current={cellMap.get(`${popover.staffId}|${popover.date}`) ?? []}
          shifts={shifts}
          onLeave={popStaff.leave_dates.includes(popover.date)}
          busy={busy}
          onClose={() => setPopover(null)}
          onAssign={(code, additional) => guarded((a) => doAssign({ employee_id: popover.staffId, date: popover.date, shift_code: code, replace: !additional }, a))}
          onClear={(asg) => guarded((a) => doClear(asg, a))}
        />
      )}

      <ConfirmDialog
        open={!!pendingEdit}
        onClose={() => setPendingEdit(null)}
        onConfirm={() => {
          const fn = pendingEdit;
          setPendingEdit(null);
          fn?.();
        }}
        title="Edit a published roster?"
        message="This roster is live. Your edits are recorded as tracked changes, the version is bumped and affected staff are re-notified."
        confirmLabel="Continue editing"
      />

      <ConfirmDialog
        open={!!override}
        onClose={() => setOverride(null)}
        loading={busy}
        tone="danger"
        requireReason
        reasonLabel="Override reason (audited)"
        confirmLabel="Assign with override"
        title="Rule violation"
        message={
          <div className="space-y-2">
            <p>{override?.message}</p>
            <p className="text-xs text-ink-muted">You may override this rule with a reason. Overrides are audited and appear in the rule-override report.</p>
          </div>
        }
        onConfirm={(reason) => override && doAssign({ ...override.input, override_reason: reason }, ack)}
      />

      <GenerateModal open={showGen} onClose={() => setShowGen(false)} rosterId={roster.id} departmentId={roster.department_id} shifts={shifts} onCommitted={refresh} />
      <PublishModal open={showPub} onClose={() => setShowPub(false)} roster={roster} onPublished={refresh} />
    </div>
  );
}
