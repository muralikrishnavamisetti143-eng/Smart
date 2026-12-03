import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { ArrowLeft, CalendarPlus, FileSignature, FileText, Lock, Mail, MessageSquarePlus, Phone, Rocket, ShieldCheck, Video, MapPin } from 'lucide-react';
import {
  Alert,
  Avatar,
  Badge,
  Button,
  Card,
  CardHeader,
  DescriptionList,
  EmptyState,
  ErrorState,
  Masked,
  PageHeader,
  StatusBadge,
  Tabs,
  Textarea,
  Timeline,
} from '@/components/ui';
import { usePermissions } from '@/auth/store';
import { apiErrorCode, apiErrorMessage } from '@/lib/http';
import { formatDate, formatDateTime, formatMoney } from '@/lib/utils';
import { useAddNote, useCandidate, useRateCandidate, useStartOnboarding } from '../api';
import { FEEDBACK_CRITERIA, type Application, type Interview } from '../types';
import { CandidateFlags, PageSkeleton, RatingStars, STAGE_LABEL, sourceLabel } from '../components/shared';
import { ScheduleInterviewModal } from '../components/ScheduleInterviewModal';
import { FeedbackModal } from '../components/FeedbackModal';
import { OfferModal } from '../components/OfferModal';

export default function CandidateProfilePage() {
  const { id } = useParams();
  const nav = useNavigate();
  const { can } = usePermissions();
  const q = useCandidate(id);
  const rate = useRateCandidate();
  const addNote = useAddNote();
  const startOnb = useStartOnboarding();
  const [tab, setTab] = useState('overview');
  const [note, setNote] = useState('');
  const [schedule, setSchedule] = useState<Application | null>(null);
  const [feedbackFor, setFeedbackFor] = useState<Interview | null>(null);
  const [offerFor, setOfferFor] = useState<Application | null>(null);

  if (q.isLoading) return <PageSkeleton rows={2} />;
  if (q.isError)
    return apiErrorCode(q.error) === 'FORBIDDEN' || (q.error as { response?: { status?: number } })?.response?.status === 403 ? (
      <Card>
        <EmptyState icon={Lock} title="Not assigned to you" description="Interviewers can only open candidates on their own interview panels." />
      </Card>
    ) : (
      <ErrorState message={apiErrorMessage(q.error)} onRetry={() => q.refetch()} />
    );
  const c = q.data!;
  const canManage = can('recruitment.manage');
  const canOffer = can('recruitment.offer.manage');
  const flags = { duplicate: !!c.duplicate_of || c.applications.some((a) => a.flags.duplicate), rehire: !!c.prior_employee_id };

  return (
    <div>
      <PageHeader
        breadcrumbs={
          <Link to="/recruitment/candidates" className="inline-flex items-center gap-1 hover:text-ink">
            <ArrowLeft className="h-3 w-3" /> Candidates
          </Link>
        }
        title={
          <span className="flex flex-wrap items-center gap-3">
            <Avatar name={c.name} size="lg" />
            {c.name}
          </span>
        }
        subtitle={c.current_role}
        actions={canManage ? <RatingStars value={c.rating} size="md" onChange={(n) => rate.mutate({ id: c.id, rating: n })} /> : <RatingStars value={c.rating} size="md" />}
      />
      {(flags.duplicate || flags.rehire) && (
        <Alert tone="amber" className="mb-4" title="Identity flags">
          <div className="flex flex-wrap items-center gap-2">
            <CandidateFlags flags={flags} />
            {c.duplicate_of && (
              <span>
                Matched on email/phone with an existing profile —{' '}
                <Link className="font-medium underline" to={`/recruitment/candidates/${c.duplicate_of}`}>
                  open original
                </Link>
                .
              </span>
            )}
            {c.prior_employee_id && <span>Former employee — a rehire will link to the prior employee record (new spell).</span>}
          </div>
        </Alert>
      )}
      {c.restricted && (
        <Alert tone="blue" className="mb-4">
          You are seeing the evaluation view. Contact details are masked and credential/background-check data is visible to HR only.
        </Alert>
      )}

      <div className="grid gap-6 lg:grid-cols-3">
        <div className="space-y-6">
          <Card>
            <CardHeader title="Contact & profile" />
            <DescriptionList
              cols={1}
              items={[
                { label: <span className="inline-flex items-center gap-1"><Mail className="h-3 w-3" /> Email</span>, value: c.restricted ? <Masked value={c.email} /> : c.email },
                { label: <span className="inline-flex items-center gap-1"><Phone className="h-3 w-3" /> Phone</span>, value: c.restricted ? <Masked value={c.phone} /> : c.phone },
                { label: 'Experience', value: c.experience_years !== undefined ? `${c.experience_years} years` : '—' },
                { label: 'Source', value: sourceLabel(c.source) },
                { label: 'Consent', value: c.consent_version ? `${c.consent_version} · ${formatDate(c.consent_at)}` : 'Not captured (added by recruiter)', hidden: c.restricted },
              ]}
            />
            {c.skills.length > 0 && (
              <div className="mt-4 flex flex-wrap gap-1.5">
                {c.skills.map((s) => (
                  <Badge key={s} tone="blue">
                    {s}
                  </Badge>
                ))}
              </div>
            )}
          </Card>
          <Card>
            <CardHeader title="Applications" />
            <ul className="space-y-3">
              {c.applications.map((a) => (
                <li key={a.id} className="rounded-lg border border-slate-200 p-3">
                  <div className="flex items-start justify-between gap-2">
                    <Link to={`/recruitment/jobs/${a.job_id}/pipeline`} className="text-sm font-medium text-ink hover:text-brand-700">
                      {a.job_title}
                    </Link>
                    <StatusBadge status={a.status === 'active' ? a.stage : a.status} label={a.status === 'active' ? STAGE_LABEL[a.stage] : undefined} />
                  </div>
                  <p className="mt-0.5 text-xs text-ink-muted">Applied {formatDate(a.submitted_at)} · {sourceLabel(a.source)}</p>
                  {a.close_reason && <p className="mt-1 text-xs text-red-700">Reason: {a.close_reason}</p>}
                  {a.status === 'active' && (
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      {canManage && (a.stage === 'screened' || a.stage === 'interview') && (
                        <Button size="sm" variant="outline" icon={<CalendarPlus className="h-3.5 w-3.5" />} onClick={() => setSchedule(a)}>
                          Schedule interview
                        </Button>
                      )}
                      {canOffer && (a.stage === 'selected' || (a.stage === 'offer' && a.offer_status === 'declined')) && (
                        <Button size="sm" variant="outline" icon={<FileSignature className="h-3.5 w-3.5" />} onClick={() => setOfferFor(a)}>
                          {a.stage === 'selected' ? 'Generate offer' : 'Revise offer'}
                        </Button>
                      )}
                    </div>
                  )}
                </li>
              ))}
            </ul>
          </Card>
        </div>

        <div className="lg:col-span-2">
          <Tabs
            className="mb-4"
            value={tab}
            onChange={setTab}
            tabs={[
              { key: 'overview', label: 'Resume' },
              { key: 'interviews', label: 'Interviews & feedback', count: c.interviews.length },
              { key: 'offers', label: 'Offer', count: c.offers.length, hidden: !canOffer },
              { key: 'notes', label: 'Notes', count: c.notes.length },
              { key: 'confidential', label: 'Credentials & background', hidden: c.restricted },
              { key: 'timeline', label: 'Timeline' },
            ]}
          />

          {tab === 'overview' && (
            <Card>
              <CardHeader title="Resume" />
              {c.resume_file_name ? (
                <div className="mb-4 flex items-center gap-3 rounded-lg border border-slate-200 bg-slate-50 px-4 py-3">
                  <FileText className="h-5 w-5 text-brand-600" />
                  <span className="text-sm font-medium text-ink">{c.resume_file_name}</span>
                  <span className="text-xs text-ink-muted">· private storage, signed-URL access</span>
                </div>
              ) : (
                <p className="mb-4 text-sm text-ink-muted">No resume uploaded.</p>
              )}
              <p className="whitespace-pre-line text-sm text-ink-soft">{c.resume_summary ?? 'No summary.'}</p>
            </Card>
          )}

          {tab === 'interviews' && (
            <div className="space-y-4">
              {c.interviews.length === 0 ? (
                <Card>
                  <EmptyState title="No interviews yet" />
                </Card>
              ) : (
                c.interviews.map((i) => (
                  <Card key={i.id}>
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div>
                        <p className="text-sm font-semibold text-ink">
                          {i.round} <span className="font-normal text-ink-muted">· {i.job_title}</span>
                        </p>
                        <p className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-ink-muted">
                          {formatDateTime(i.scheduled_at)} · {i.duration_min} min ·{' '}
                          {i.mode === 'online' ? (
                            <span className="inline-flex items-center gap-1">
                              <Video className="h-3 w-3" /> Online
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1">
                              <MapPin className="h-3 w-3" /> {i.location}
                            </span>
                          )}
                        </p>
                        <p className="mt-1 text-xs text-ink-soft">Panel: {i.interviewers.map((p) => p.name).join(', ')}</p>
                      </div>
                      <div className="flex items-center gap-2">
                        {i.average_score != null && <Badge tone="purple">Avg {i.average_score}/5</Badge>}
                        <StatusBadge status={i.status} />
                        {i.my_feedback_due && (
                          <Button size="sm" icon={<MessageSquarePlus className="h-3.5 w-3.5" />} onClick={() => setFeedbackFor(i)}>
                            Give feedback
                          </Button>
                        )}
                      </div>
                    </div>
                    {i.feedback_pending.length > 0 && i.status !== 'cancelled' && <p className="mt-2 text-xs text-amber-700">Feedback pending from: {i.feedback_pending.join(', ')}</p>}
                    {i.feedback.length > 0 && (
                      <div className="mt-3 space-y-3 border-t border-slate-100 pt-3">
                        {i.feedback.map((f) => (
                          <div key={f.interviewer_id} className="rounded-lg bg-slate-50 p-3">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <p className="text-sm font-medium text-ink">{f.interviewer_name}</p>
                              <StatusBadge status={f.recommendation} tone={f.recommendation === 'proceed' ? 'green' : f.recommendation === 'hold' ? 'amber' : 'red'} />
                            </div>
                            <div className="mt-2 grid gap-1 sm:grid-cols-2">
                              {FEEDBACK_CRITERIA.map((cr) => (
                                <p key={cr.key} className="flex justify-between text-xs text-ink-soft">
                                  <span>{cr.label}</span>
                                  <span className="font-semibold text-ink">{f.scores[cr.key] ?? '—'}/5</span>
                                </p>
                              ))}
                            </div>
                            <p className="mt-2 text-sm text-ink-soft">{f.comments}</p>
                          </div>
                        ))}
                      </div>
                    )}
                  </Card>
                ))
              )}
            </div>
          )}

          {tab === 'offers' && (
            <div className="space-y-4">
              {c.offers.length === 0 ? (
                <Card>
                  <EmptyState icon={FileSignature} title="No offer yet" description="Offers can be generated once the candidate is Selected." />
                </Card>
              ) : (
                c.offers.map((o) => (
                  <Card key={o.id}>
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div>
                        <p className="text-sm font-semibold text-ink">
                          {o.designation} · v{o.version}
                        </p>
                        <p className="text-xs text-ink-muted">
                          CTC {formatMoney(o.ctc)} · joining {formatDate(o.joining_date)} · sent {formatDate(o.sent_at)}
                        </p>
                        {o.decline_reason && <p className="mt-1 text-xs text-red-700">Declined: {o.decline_reason}</p>}
                      </div>
                      <div className="flex items-center gap-2">
                        <StatusBadge status={o.status} />
                        {o.status === 'accepted' &&
                          (o.onboarding_id ? (
                            <Button size="sm" variant="outline" onClick={() => nav(`/recruitment/onboarding/${o.onboarding_id}`)}>
                              Open onboarding
                            </Button>
                          ) : (
                            can('onboarding.manage') && (
                              <Button size="sm" icon={<Rocket className="h-3.5 w-3.5" />} loading={startOnb.isPending} onClick={async () => nav(`/recruitment/onboarding/${(await startOnb.mutateAsync(o.id)).id}`)}>
                                Start onboarding
                              </Button>
                            )
                          ))}
                      </div>
                    </div>
                    <details className="mt-3">
                      <summary className="cursor-pointer text-xs font-medium text-brand-700">View letter</summary>
                      <pre className="mt-2 whitespace-pre-wrap rounded-lg bg-slate-50 p-3 font-sans text-sm text-ink-soft">{o.letter}</pre>
                    </details>
                  </Card>
                ))
              )}
            </div>
          )}

          {tab === 'notes' && (
            <Card>
              {can(['recruitment.manage', 'recruitment.requisition.create']) && (
                <div className="mb-4 space-y-2">
                  <Textarea rows={3} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Add a note (visible to recruiters and the hiring manager)" />
                  <div className="flex justify-end">
                    <Button
                      size="sm"
                      disabled={note.trim().length < 2}
                      loading={addNote.isPending}
                      onClick={async () => {
                        await addNote.mutateAsync({ id: c.id, text: note.trim() });
                        setNote('');
                      }}
                    >
                      Add note
                    </Button>
                  </div>
                </div>
              )}
              {c.notes.length === 0 ? (
                <EmptyState title="No notes yet" />
              ) : (
                <ul className="space-y-3">
                  {c.notes.map((n) => (
                    <li key={n.id} className="rounded-lg bg-slate-50 p-3">
                      <p className="text-sm text-ink">{n.text}</p>
                      <p className="mt-1 text-xs text-ink-muted">
                        {n.by_name} · {formatDateTime(n.at)}
                      </p>
                    </li>
                  ))}
                </ul>
              )}
            </Card>
          )}

          {tab === 'confidential' && !c.restricted && (
            <Card>
              <CardHeader title="Credentials & background check" subtitle="Confidential — HR / recruiter only. Access is audited." actions={<ShieldCheck className="h-5 w-5 text-emerald-600" />} />
              {(c.credentials ?? []).length === 0 ? (
                <p className="text-sm text-ink-muted">No credentials declared.</p>
              ) : (
                <ul className="mb-4 divide-y divide-slate-100">
                  {c.credentials!.map((cr) => (
                    <li key={cr.number} className="flex flex-wrap items-center justify-between gap-2 py-2.5 text-sm">
                      <span className="font-medium text-ink">{cr.type}</span>
                      <span className="text-ink-soft">{cr.issuing_body}</span>
                      <span className="font-mono text-xs">{cr.number}</span>
                      <span className="text-xs text-ink-muted">exp. {formatDate(cr.expiry_date)}</span>
                    </li>
                  ))}
                </ul>
              )}
              <div className="rounded-lg border border-slate-200 p-3 text-sm">
                <p className="text-xs font-medium text-ink-muted">Background check</p>
                {c.background_check ? (
                  <div className="mt-1 flex flex-wrap items-center gap-2">
                    <StatusBadge status={c.background_check.status} tone={c.background_check.status === 'clear' ? 'green' : undefined} />
                    <span className="text-ink-soft">{c.background_check.provider}</span>
                    {c.background_check.remarks && <span className="text-xs text-ink-muted">— {c.background_check.remarks}</span>}
                  </div>
                ) : (
                  <p className="mt-1 text-ink-muted">Not initiated (starts at onboarding).</p>
                )}
              </div>
            </Card>
          )}

          {tab === 'timeline' && (
            <Card>
              <Timeline
                items={c.timeline.map((h) => ({ id: h.id, title: h.action, meta: `${h.by_name} · ${formatDateTime(h.at)}`, body: h.note, tone: /reject|withdraw|declin/i.test(h.action) ? 'red' : /hired|accepted|selected/i.test(h.action) ? 'green' : undefined }))}
              />
            </Card>
          )}
        </div>
      </div>

      {schedule && <ScheduleInterviewModal open onClose={() => setSchedule(null)} application={schedule} />}
      {feedbackFor && <FeedbackModal open onClose={() => setFeedbackFor(null)} interview={feedbackFor} />}
      {offerFor && <OfferModal open onClose={() => setOfferFor(null)} application={offerFor} />}
    </div>
  );
}
