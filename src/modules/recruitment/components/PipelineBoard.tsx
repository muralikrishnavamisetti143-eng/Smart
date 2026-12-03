import { useMemo, useState, type DragEvent } from 'react';
import { Link } from 'react-router-dom';
import { toast } from 'sonner';
import { ArrowRight, CalendarPlus, FileSignature, MessageSquareWarning, MoreHorizontal, UserX, XCircle } from 'lucide-react';
import { Avatar, Badge, Button, ConfirmDialog, EmptyState, ErrorState, Skeleton, StatusBadge } from '@/components/ui';
import { usePermissions } from '@/auth/store';
import { apiErrorCode, apiErrorMessage } from '@/lib/http';
import { cn, fromNow } from '@/lib/utils';
import { useApplications, useMoveStage } from '../api';
import { STAGES, type Application, type Stage } from '../types';
import { CandidateFlags, RatingStars, STAGE_LABEL } from './shared';
import { ScheduleInterviewModal } from './ScheduleInterviewModal';
import { OfferModal } from './OfferModal';

export function PipelineBoard({ jobId }: { jobId: string }) {
  const { can } = usePermissions();
  const canManage = can('recruitment.manage');
  const canOffer = can('recruitment.offer.manage');
  const q = useApplications({ job_id: jobId, page_size: 200 });
  const move = useMoveStage();
  const [dragging, setDragging] = useState<Application | null>(null);
  const [overCol, setOverCol] = useState<Stage | null>(null);
  const [closeAction, setCloseAction] = useState<{ app: Application; kind: 'rejected' | 'withdrawn' } | null>(null);
  const [schedule, setSchedule] = useState<Application | null>(null);
  const [offerFor, setOfferFor] = useState<Application | null>(null);
  const [menu, setMenu] = useState<string | null>(null);
  const [showClosed, setShowClosed] = useState(false);

  const apps = q.data?.items ?? [];
  const active = useMemo(() => apps.filter((a) => a.status === 'active' || a.status === 'hired'), [apps]);
  const closed = useMemo(() => apps.filter((a) => a.status === 'rejected' || a.status === 'withdrawn'), [apps]);

  const doMove = async (a: Application, to: Stage) => {
    const from = STAGES.indexOf(a.stage);
    const target = STAGES.indexOf(to);
    if (target === from) return;
    if (target !== from + 1) {
      toast.error(`Can't move ${a.candidate.name} from ${STAGE_LABEL[a.stage]} to ${STAGE_LABEL[to]} — stages can't be skipped or reversed.`);
      return;
    }
    if (to === 'offer') {
      if (canOffer) setOfferFor(a);
      else toast.error('Moving to Offer requires generating an offer (offer permission needed).');
      return;
    }
    if (to === 'hired') {
      toast.info('Candidates move to Hired automatically when onboarding is activated.');
      return;
    }
    try {
      await move.mutateAsync({ id: a.id, to_stage: to, version: a.version });
    } catch (e) {
      const code = apiErrorCode(e);
      if (code === 'VERSION_CONFLICT') q.refetch();
      toast.error(apiErrorMessage(e));
    }
  };

  const onDrop = (e: DragEvent, to: Stage) => {
    e.preventDefault();
    setOverCol(null);
    if (dragging) void doMove(dragging, to);
    setDragging(null);
  };

  if (q.isLoading)
    return (
      <div className="grid gap-3 md:grid-cols-3 xl:grid-cols-6">
        {STAGES.map((s) => (
          <Skeleton key={s} className="h-64" />
        ))}
      </div>
    );
  if (q.isError) return <ErrorState message={apiErrorMessage(q.error)} onRetry={() => q.refetch()} />;
  if (!apps.length) return <EmptyState title="No applications yet" description="Applications from the careers portal and candidates you add will appear here." />;

  return (
    <div>
      {/* Funnel counts */}
      <div className="mb-3 flex flex-wrap items-center gap-2 text-xs text-ink-muted">
        {STAGES.map((s, i) => (
          <span key={s} className="inline-flex items-center gap-1">
            <span className="font-medium text-ink">{STAGE_LABEL[s]}</span>
            <span className="rounded-full bg-slate-100 px-1.5 py-0.5 font-semibold">{active.filter((a) => a.stage === s).length}</span>
            {i < STAGES.length - 1 && <ArrowRight className="h-3 w-3" aria-hidden />}
          </span>
        ))}
        {!canManage && <Badge tone="blue">View only — recruiters move stages</Badge>}
      </div>

      <div className="grid gap-3 md:grid-cols-3 xl:grid-cols-6" role="list" aria-label="Pipeline board">
        {STAGES.map((stage) => {
          const items = active.filter((a) => a.stage === stage);
          const validTarget = dragging ? STAGES.indexOf(stage) === STAGES.indexOf(dragging.stage) + 1 : false;
          return (
            <section
              key={stage}
              aria-label={`${STAGE_LABEL[stage]} column`}
              onDragOver={(e) => {
                if (!dragging) return;
                e.preventDefault();
                setOverCol(stage);
              }}
              onDragLeave={() => setOverCol((c) => (c === stage ? null : c))}
              onDrop={(e) => onDrop(e, stage)}
              className={cn(
                'flex min-h-[220px] flex-col rounded-xl border bg-slate-50/70 p-2 transition',
                dragging && validTarget && 'border-brand-300 bg-brand-50/60',
                dragging && !validTarget && dragging.stage !== stage && 'opacity-60',
                overCol === stage && dragging && !validTarget && 'border-red-300 bg-red-50/60',
                !dragging && 'border-slate-200',
              )}
            >
              <header className="mb-2 flex items-center justify-between px-1">
                <h4 className="text-xs font-semibold uppercase tracking-wide text-ink-muted">{STAGE_LABEL[stage]}</h4>
                <span className="rounded-full bg-white px-2 py-0.5 text-xs font-semibold text-ink shadow-sm">{items.length}</span>
              </header>
              <div className="flex flex-1 flex-col gap-2">
                {items.map((a) => {
                  const idx = STAGES.indexOf(a.stage);
                  const next = STAGES[idx + 1];
                  return (
                    <article
                      key={a.id}
                      role="listitem"
                      draggable={canManage && a.status === 'active'}
                      onDragStart={() => setDragging(a)}
                      onDragEnd={() => {
                        setDragging(null);
                        setOverCol(null);
                      }}
                      className={cn('relative rounded-lg border border-slate-200 bg-white p-3 shadow-sm', canManage && a.status === 'active' && 'cursor-grab active:cursor-grabbing')}
                    >
                      <div className="flex items-start gap-2">
                        <Avatar name={a.candidate.name} size="sm" />
                        <div className="min-w-0 flex-1">
                          <Link to={`/recruitment/candidates/${a.candidate_id}`} className="block truncate text-sm font-medium text-ink hover:text-brand-700">
                            {a.candidate.name}
                          </Link>
                          <p className="truncate text-xs text-ink-muted">{a.candidate.current_role ?? '—'}</p>
                        </div>
                        {canManage && a.status === 'active' && (
                          <div className="relative">
                            <button
                              type="button"
                              className="rounded p-1 text-ink-muted hover:bg-slate-100"
                              aria-label={`More actions for ${a.candidate.name}`}
                              aria-expanded={menu === a.id}
                              onClick={() => setMenu(menu === a.id ? null : a.id)}
                            >
                              <MoreHorizontal className="h-4 w-4" />
                            </button>
                            {menu === a.id && (
                              <div className="absolute right-0 z-10 mt-1 w-40 rounded-lg border border-slate-200 bg-white py-1 text-sm shadow-lg" role="menu">
                                <button role="menuitem" className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-red-700 hover:bg-red-50" onClick={() => { setMenu(null); setCloseAction({ app: a, kind: 'rejected' }); }}>
                                  <XCircle className="h-4 w-4" /> Reject
                                </button>
                                <button role="menuitem" className="flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-slate-50" onClick={() => { setMenu(null); setCloseAction({ app: a, kind: 'withdrawn' }); }}>
                                  <UserX className="h-4 w-4" /> Withdraw
                                </button>
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                      <div className="mt-2 flex flex-wrap items-center gap-1.5">
                        <RatingStars value={a.candidate.rating} />
                        {a.candidate.experience_years !== undefined && <span className="text-[11px] text-ink-muted">{a.candidate.experience_years} yrs</span>}
                      </div>
                      <div className="mt-1.5 flex flex-wrap gap-1">
                        <CandidateFlags flags={a.flags} />
                        {a.feedback_pending > 0 && (
                          <Badge tone="amber" icon={<MessageSquareWarning className="h-3 w-3" aria-hidden />}>
                            {a.feedback_pending} feedback pending
                          </Badge>
                        )}
                        {a.offer_status && <StatusBadge status={a.offer_status} label={`Offer ${a.offer_status}`} />}
                      </div>
                      <p className="mt-1.5 text-[11px] text-ink-muted">In stage {fromNow(a.stage_entered_at)}</p>
                      {canManage && a.status === 'active' && (
                        <div className="mt-2 flex flex-wrap gap-1.5">
                          {(a.stage === 'screened' || a.stage === 'interview') && (
                            <Button size="sm" variant="outline" icon={<CalendarPlus className="h-3.5 w-3.5" />} onClick={() => setSchedule(a)}>
                              Interview
                            </Button>
                          )}
                          {next && next !== 'hired' && next !== 'offer' && (
                            <Button
                              size="sm"
                              variant="secondary"
                              icon={<ArrowRight className="h-3.5 w-3.5" />}
                              onClick={() => doMove(a, next)}
                              disabled={move.isPending || (next === 'selected' && (a.feedback_pending > 0 || a.interviews_total === 0))}
                              title={next === 'selected' && (a.feedback_pending > 0 || a.interviews_total === 0) ? 'Selection is blocked until all interview feedback is in' : undefined}
                            >
                              {STAGE_LABEL[next]}
                            </Button>
                          )}
                          {(a.stage === 'selected' || (a.stage === 'offer' && a.offer_status === 'declined')) && canOffer && (
                            <Button size="sm" variant="secondary" icon={<FileSignature className="h-3.5 w-3.5" />} onClick={() => setOfferFor(a)}>
                              {a.stage === 'offer' ? 'Revise offer' : 'Offer'}
                            </Button>
                          )}
                        </div>
                      )}
                    </article>
                  );
                })}
                {!items.length && <p className="px-1 py-6 text-center text-xs text-ink-muted">No candidates</p>}
              </div>
            </section>
          );
        })}
      </div>

      {closed.length > 0 && (
        <div className="mt-4">
          <Button variant="ghost" size="sm" onClick={() => setShowClosed((s) => !s)}>
            {showClosed ? 'Hide' : 'Show'} rejected / withdrawn ({closed.length})
          </Button>
          {showClosed && (
            <ul className="mt-2 divide-y divide-slate-100 rounded-xl border border-slate-200 bg-white">
              {closed.map((a) => (
                <li key={a.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 text-sm">
                  <Link to={`/recruitment/candidates/${a.candidate_id}`} className="font-medium text-ink hover:text-brand-700">
                    {a.candidate.name}
                  </Link>
                  <span className="text-xs text-ink-muted">at {STAGE_LABEL[a.stage]}</span>
                  <span className="flex-1 truncate text-xs text-ink-soft">{a.close_reason}</span>
                  <StatusBadge status={a.status} />
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      <ConfirmDialog
        open={!!closeAction}
        onClose={() => setCloseAction(null)}
        title={closeAction?.kind === 'rejected' ? `Reject ${closeAction?.app.candidate.name}?` : `Withdraw ${closeAction?.app.candidate.name}?`}
        message="The application will be closed and any scheduled interviews cancelled. The reason is recorded in the audit trail."
        confirmLabel={closeAction?.kind === 'rejected' ? 'Reject' : 'Withdraw'}
        tone="danger"
        requireReason
        loading={move.isPending}
        onConfirm={async (reason) => {
          if (!closeAction) return;
          try {
            await move.mutateAsync({ id: closeAction.app.id, to_stage: closeAction.kind, reason, version: closeAction.app.version });
            setCloseAction(null);
          } catch (e) {
            if (apiErrorCode(e) === 'VERSION_CONFLICT') q.refetch();
            toast.error(apiErrorMessage(e));
          }
        }}
      />
      {schedule && <ScheduleInterviewModal open onClose={() => setSchedule(null)} application={schedule} />}
      {offerFor && <OfferModal open onClose={() => setOfferFor(null)} application={offerFor} />}
    </div>
  );
}
