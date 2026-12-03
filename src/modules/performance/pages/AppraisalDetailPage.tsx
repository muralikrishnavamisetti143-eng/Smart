import { useMemo, useState, type ReactNode } from 'react';
import { Link, useParams } from 'react-router-dom';
import { Award, CheckCircle2, Lock, MessageSquarePlus, Scale, Send, ShieldCheck, Users } from 'lucide-react';
import {
  Alert,
  Avatar,
  Badge,
  Button,
  Card,
  CardHeader,
  ConfirmDialog,
  DescriptionList,
  EmptyState,
  Field,
  Input,
  Modal,
  PageHeader,
  Select,
  Stepper,
  StatusBadge,
  Textarea,
  Timeline,
} from '@/components/ui';
import { usePermissions } from '@/auth/store';
import { formatDate, formatDateTime, titleCase } from '@/lib/utils';
import { useAppraisal, useAppraisalAction, usePeople } from '../api';
import { GoalTable } from '../components/Goals';
import { OutcomeModal } from '../components/OutcomeModal';
import { AnonymityIndicator, CycleStatusBadge, QueryBlock, RatingPicker, RatingValue, StageBadge } from '../components/shared';
import type { AppraisalDetail, Criterion, Scores } from '../types';
import { APPRAISAL_STAGES } from '../types';

const STEPS = ['Self', 'Manager', '360', 'Calibration', 'Sign-off', 'Acknowledge'];

function weightedPreview(scores: Scores, criteria: Criterion[]) {
  let s = 0;
  let w = 0;
  criteria.forEach((c) => {
    if (typeof scores[c.id] === 'number') {
      s += scores[c.id]! * c.weight;
      w += c.weight;
    }
  });
  return w ? Math.round((s / w) * 10) / 10 : null;
}

function ScoreForm({
  a,
  kind,
  onDone,
}: {
  a: AppraisalDetail;
  kind: 'self' | 'review';
  onDone: () => void;
}) {
  const [scores, setScores] = useState<Scores>({});
  const [comments, setComments] = useState('');
  const [confirm, setConfirm] = useState(false);
  const m = useAppraisalAction<{ scores: Scores; comments: string }>(a.id, kind, kind === 'self' ? 'Self-assessment submitted' : 'Manager review submitted', onDone);
  const crit = a.cycle.criteria;
  const complete = crit.every((c) => typeof scores[c.id] === 'number') && comments.trim().length >= 10;
  const preview = weightedPreview(scores, crit);
  return (
    <Card>
      <CardHeader
        title={kind === 'self' ? 'Your self-assessment' : 'Manager review & rating'}
        subtitle={kind === 'self' ? 'Rate yourself against each criterion. You cannot edit after submitting.' : 'Self-assessment is visible on the left. The weighted rating is computed by the server from these scores.'}
        actions={preview !== null ? <span className="text-sm">Weighted: <RatingValue value={preview} scale={a.cycle.rating_scale} /></span> : undefined}
      />
      <div className="space-y-4">
        {crit.map((c) => (
          <div key={c.id} className="grid grid-cols-1 gap-2 sm:grid-cols-3 sm:items-center">
            <div>
              <p className="text-sm font-medium text-ink">
                {c.name} <span className="text-xs text-ink-muted">· {c.weight}%</span>
              </p>
              {c.description && <p className="text-xs text-ink-muted">{c.description}</p>}
              {kind === 'review' && a.self_assessment && <p className="text-xs text-ink-muted">Self: {a.self_assessment.scores[c.id] ?? '—'}</p>}
            </div>
            <div className="sm:col-span-2">
              <RatingPicker label={c.name} scale={a.cycle.rating_scale} value={scores[c.id]} onChange={(v) => setScores((s) => ({ ...s, [c.id]: v }))} />
            </div>
          </div>
        ))}
        <Field label={kind === 'self' ? 'Summary of achievements' : 'Review comments'} required hint="Minimum 10 characters">
          <Textarea rows={4} value={comments} onChange={(e) => setComments(e.target.value)} />
        </Field>
        <div className="flex justify-end">
          <Button icon={<Send className="h-4 w-4" />} disabled={!complete} onClick={() => setConfirm(true)}>
            {kind === 'self' ? 'Submit self-assessment' : 'Submit review'}
          </Button>
        </div>
      </div>
      <ConfirmDialog
        open={confirm}
        onClose={() => setConfirm(false)}
        title={kind === 'self' ? 'Submit self-assessment?' : 'Submit manager review?'}
        message={kind === 'self' ? 'Your manager will be notified to start the review.' : `Rating ${preview ?? '—'} will move the appraisal to 360 feedback.`}
        confirmLabel="Submit"
        loading={m.isPending}
        onConfirm={() => m.mutate({ scores, comments }, { onSuccess: () => setConfirm(false) })}
      />
    </Card>
  );
}

function RequestFeedbackModal({ a, onClose }: { a: AppraisalDetail; onClose: () => void }) {
  const people = usePeople();
  const [sel, setSel] = useState<string[]>([]);
  const [pick, setPick] = useState('');
  const m = useAppraisalAction<{ reviewer_ids: string[] }>(a.id, 'feedback-requests', '360 feedback requested', onClose);
  const already = new Set(a.feedback_requests.map((r) => r.reviewer_id));
  const options = (people.data ?? []).filter((p) => p.id !== a.employee_id && !already.has(p.id) && !sel.includes(p.id)).map((p) => ({ value: p.id, label: `${p.name} · ${p.designation ?? ''} · ${p.department ?? ''}` }));
  return (
    <Modal
      open
      onClose={onClose}
      title="Request 360 feedback"
      description={a.cycle.anonymous_360 ? 'Reviewers respond anonymously; the employee and manager see consolidated themes only.' : 'Feedback in this cycle is named.'}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button disabled={!sel.length} loading={m.isPending} onClick={() => m.mutate({ reviewer_ids: sel })}>
            Send {sel.length || ''} request(s)
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <div className="flex gap-2">
          <Select className="flex-1" value={pick} onChange={(e) => setPick(e.target.value)} placeholder={people.isLoading ? 'Loading…' : 'Choose a peer'} options={options} aria-label="Peer" />
          <Button
            variant="outline"
            disabled={!pick}
            onClick={() => {
              setSel((s) => [...s, pick]);
              setPick('');
            }}
          >
            Add
          </Button>
        </div>
        {sel.length === 0 ? (
          <p className="text-sm text-ink-muted">No reviewers selected.</p>
        ) : (
          <ul className="space-y-1">
            {sel.map((id) => {
              const p = people.data?.find((x) => x.id === id);
              return (
                <li key={id} className="flex items-center justify-between rounded-lg bg-slate-50 px-3 py-2 text-sm">
                  <span>{p?.name}</span>
                  <Button size="sm" variant="ghost" onClick={() => setSel((s) => s.filter((x) => x !== id))}>
                    Remove
                  </Button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </Modal>
  );
}

function CalibrateCard({ a, onDone }: { a: AppraisalDetail; onDone: () => void }) {
  const base = a.manager_review?.rating ?? a.cycle.rating_scale.min;
  const [rating, setRating] = useState(String(base));
  const [confirm, setConfirm] = useState(false);
  const m = useAppraisalAction<{ adjusted_rating: number; note?: string }>(a.id, 'calibrate', 'Calibration recorded', onDone);
  const n = Number(rating);
  const valid = !Number.isNaN(n) && n >= a.cycle.rating_scale.min && n <= a.cycle.rating_scale.max;
  return (
    <Card>
      <CardHeader title="Calibrate rating" subtitle="Adjusting (or upholding) a rating requires a note. The change is audited." />
      <div className="flex flex-wrap items-end gap-3">
        <Field label="Manager rating">
          <RatingValue value={a.manager_review?.rating} scale={a.cycle.rating_scale} />
        </Field>
        <Field label="Calibrated rating" required error={valid ? undefined : `Between ${a.cycle.rating_scale.min} and ${a.cycle.rating_scale.max}`}>
          <Input type="number" step={0.1} min={a.cycle.rating_scale.min} max={a.cycle.rating_scale.max} value={rating} onChange={(e) => setRating(e.target.value)} className="w-28" invalid={!valid} />
        </Field>
        <Button icon={<Scale className="h-4 w-4" />} disabled={!valid} onClick={() => setConfirm(true)}>
          Record calibration
        </Button>
      </div>
      <ConfirmDialog
        open={confirm}
        onClose={() => setConfirm(false)}
        title="Record calibration"
        message={`${a.manager_review?.rating ?? '—'} → ${n}. The appraisal moves to sign-off.`}
        requireReason
        reasonLabel="Calibration note"
        confirmLabel="Calibrate"
        loading={m.isPending}
        onConfirm={(note) => m.mutate({ adjusted_rating: n, note }, { onSuccess: () => setConfirm(false) })}
      />
    </Card>
  );
}

export default function AppraisalDetailPage() {
  const { id } = useParams();
  const q = useAppraisal(id);
  const { user } = usePermissions();
  const a = q.data;
  const [dialog, setDialog] = useState<null | 'request' | 'close' | 'signoff' | 'ack' | 'outcome'>(null);
  const refresh = () => q.refetch();
  const close = useAppraisalAction(id ?? '', 'feedback/close', '360 feedback closed — moved to calibration', () => setDialog(null));
  const signoff = useAppraisalAction<{ comment?: string }>(id ?? '', 'signoff', 'Appraisal signed off', () => setDialog(null));
  const ack = useAppraisalAction<{ comment?: string }>(id ?? '', 'acknowledge', 'Acknowledged', () => setDialog(null));
  const [ackComment, setAckComment] = useState('');

  const isSelf = a?.employee_id === user?.employee_id;
  const stepIdx = a ? Math.min(APPRAISAL_STAGES.indexOf(a.stage), STEPS.length) : 0;
  const locked = a?.cycle.status === 'locked' || a?.cycle.status === 'closed';
  const crit = a?.cycle.criteria ?? [];
  const pendingFb = useMemo(() => a?.feedback_requests.filter((r) => r.status === 'requested').length ?? 0, [a]);

  return (
    <div>
      <QueryBlock isLoading={q.isLoading} error={q.error} onRetry={refresh} rows={4}>
        {a && (
          <div className="space-y-6">
            <PageHeader
              breadcrumbs={<Link to={isSelf ? '/me/appraisal' : '/performance/appraisals'} className="hover:underline">{isSelf ? 'My appraisal' : 'Appraisals'}</Link>}
              title={
                <span className="inline-flex items-center gap-3">
                  <Avatar name={a.employee?.name} />
                  {a.employee?.name}
                </span>
              }
              subtitle={`${a.employee?.designation ?? ''} · ${a.employee?.department ?? ''} · ${a.cycle.name}`}
              actions={
                <div className="flex items-center gap-2">
                  <CycleStatusBadge status={a.cycle.status} />
                  <StageBadge stage={a.stage} />
                </div>
              }
            />
            <Card>
              <Stepper steps={STEPS} current={stepIdx} />
              {locked && (
                <p className="mt-3 inline-flex items-center gap-1 text-xs text-violet-700">
                  <Lock className="h-3 w-3" /> Cycle locked — read-only (CYCLE_LOCKED).
                </p>
              )}
              <div className="mt-4 flex flex-wrap gap-2 border-t border-slate-100 pt-4">
                <ActionButton allowed={a.permissions.request_feedback} reason={a.permissions.reasons.request_feedback} icon={<MessageSquarePlus className="h-4 w-4" />} onClick={() => setDialog('request')} hideWhenSelf={isSelf}>
                  Request 360
                </ActionButton>
                <ActionButton allowed={a.permissions.close_feedback} reason={a.permissions.reasons.close_feedback} icon={<Users className="h-4 w-4" />} onClick={() => setDialog('close')} hideWhenSelf={isSelf}>
                  Close 360 → calibration
                </ActionButton>
                <ActionButton allowed={a.permissions.signoff} reason={a.permissions.reasons.signoff} icon={<ShieldCheck className="h-4 w-4" />} onClick={() => setDialog('signoff')} variant="success">
                  Sign off
                </ActionButton>
                <ActionButton allowed={a.permissions.acknowledge} reason={a.permissions.reasons.acknowledge} icon={<CheckCircle2 className="h-4 w-4" />} onClick={() => setDialog('ack')} hideWhenOthers={!isSelf}>
                  Acknowledge
                </ActionButton>
                <ActionButton allowed={a.permissions.outcome} reason={a.permissions.reasons.outcome} icon={<Award className="h-4 w-4" />} onClick={() => setDialog('outcome')} hideWhenSelf={isSelf}>
                  Produce outcome
                </ActionButton>
              </div>
              {!a.permissions.review && a.stage === 'manager' && !isSelf && <p className="mt-2 text-xs text-ink-muted">{a.permissions.reasons.review}</p>}
              {a.stage === 'self' && !isSelf && (
                <Alert tone="amber" className="mt-3">
                  Manager review is blocked until {a.employee?.name} submits the self-assessment (SELF_ASSESSMENT_REQUIRED). Due {formatDate(a.cycle.stage_dates.self_due)}.
                </Alert>
              )}
            </Card>

            {a.permissions.self && <ScoreForm a={a} kind="self" onDone={refresh} />}
            {a.permissions.review && <ScoreForm a={a} kind="review" onDone={refresh} />}
            {a.permissions.calibrate && <CalibrateCard a={a} onDone={refresh} />}

            <div className="grid grid-cols-1 gap-6 xl:grid-cols-3">
              <div className="space-y-6 xl:col-span-2">
                <Card padded={false}>
                  <div className="p-5 pb-3">
                    <CardHeader
                      className="mb-0"
                      title="Criteria scores"
                      subtitle="Final rating is a weighted roll-up of criteria, reproducible from these inputs"
                      actions={a.final_rating !== null && a.final_rating !== undefined ? <RatingValue value={a.final_rating} scale={a.cycle.rating_scale} /> : undefined}
                    />
                  </div>
                  <div className="overflow-x-auto">
                    <table className="min-w-full divide-y divide-slate-200 text-sm">
                      <thead className="bg-slate-50 text-left text-xs font-semibold uppercase tracking-wide text-ink-muted">
                        <tr>
                          <th className="px-4 py-2">Criterion</th>
                          <th className="px-4 py-2 text-right">Weight</th>
                          <th className="px-4 py-2 text-center">Self</th>
                          <th className="px-4 py-2 text-center">Manager</th>
                          <th className="px-4 py-2 text-center">360 avg</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {crit.map((c) => (
                          <tr key={c.id}>
                            <td className="px-4 py-2.5 text-ink">{c.name}</td>
                            <td className="px-4 py-2.5 text-right">{c.weight}%</td>
                            <td className="px-4 py-2.5 text-center">{a.self_assessment?.scores[c.id] ?? '—'}</td>
                            <td className="px-4 py-2.5 text-center">{a.manager_review?.scores[c.id] ?? '—'}</td>
                            <td className="px-4 py-2.5 text-center">{a.feedback.average_scores[c.id] ?? '—'}</td>
                          </tr>
                        ))}
                      </tbody>
                      <tfoot className="bg-slate-50 text-sm font-medium">
                        <tr>
                          <td className="px-4 py-2">Weighted rating</td>
                          <td />
                          <td className="px-4 py-2 text-center">{a.self_assessment ? weightedPreview(a.self_assessment.scores, crit) : '—'}</td>
                          <td className="px-4 py-2 text-center">{a.manager_review?.rating ?? '—'}</td>
                          <td />
                        </tr>
                      </tfoot>
                    </table>
                  </div>
                  <div className="grid grid-cols-1 gap-4 p-5 sm:grid-cols-2">
                    <div>
                      <p className="text-xs font-medium text-ink-muted">Self comments</p>
                      <p className="mt-1 text-sm text-ink-soft">{a.self_assessment?.comments ?? 'Not submitted yet'}</p>
                    </div>
                    <div>
                      <p className="text-xs font-medium text-ink-muted">Manager comments</p>
                      <p className="mt-1 text-sm text-ink-soft">
                        {a.manager_review ? `${a.manager_review.comments} — ${a.manager_review.by_name}` : isSelf && APPRAISAL_STAGES.indexOf(a.stage) >= 2 ? 'Visible after sign-off' : 'Not submitted yet'}
                      </p>
                    </div>
                  </div>
                </Card>

                <Card>
                  <CardHeader
                    title="360 feedback"
                    subtitle={`${a.feedback.received} of ${a.feedback.requested} received${pendingFb ? ` · ${pendingFb} pending` : ''}`}
                    actions={<AnonymityIndicator anonymous={a.feedback.anonymous} />}
                  />
                  {a.feedback.mode === 'hidden' ? (
                    <EmptyState title="Consolidated feedback appears after sign-off" description="Individual reviewer responses are never shown to you." />
                  ) : a.feedback.received === 0 ? (
                    <EmptyState title="No 360 feedback received yet" />
                  ) : a.feedback.mode === 'raw' ? (
                    <div className="space-y-3">
                      <Alert tone="amber">Raw responses with reviewer identity are restricted to HR/admin. This view is audited.</Alert>
                      {a.feedback.raw?.map((f) => (
                        <div key={f.id} className="rounded-lg border border-slate-200 p-3">
                          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-ink-muted">
                            <span className="font-medium text-ink">
                              {f.reviewer?.name} {f.anonymous && <Badge tone="purple">anonymous to employee</Badge>}
                            </span>
                            <span>{formatDateTime(f.submitted_at)}</span>
                          </div>
                          <p className="mt-1 text-sm text-ink-soft">{f.comments}</p>
                          <p className="mt-1 text-xs text-ink-muted">
                            {Object.entries(f.scores)
                              .map(([k, v]) => `${crit.find((c) => c.id === k)?.name ?? k}: ${v}`)
                              .join(' · ')}
                          </p>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div>
                      <p className="mb-2 text-xs font-medium text-ink-muted">Consolidated themes</p>
                      <ul className="list-disc space-y-1 pl-5 text-sm text-ink-soft">
                        {a.feedback.themes.map((t) => (
                          <li key={t}>{t}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                  {!isSelf && a.feedback_requests.length > 0 && (
                    <div className="mt-4 border-t border-slate-100 pt-3">
                      <p className="mb-2 text-xs font-medium text-ink-muted">Requested reviewers</p>
                      <div className="flex flex-wrap gap-2">
                        {a.feedback_requests.map((r) => (
                          <span key={r.id} className="inline-flex items-center gap-1.5 rounded-full bg-slate-50 px-2 py-1 text-xs">
                            {r.reviewer?.name ?? 'Reviewer'} <StatusBadge status={r.status === 'submitted' ? 'submitted' : 'pending'} label={r.status === 'submitted' ? 'Received' : 'Pending'} tone={r.status === 'submitted' ? 'green' : 'amber'} />
                          </span>
                        ))}
                      </div>
                    </div>
                  )}
                </Card>

                <Card padded={false}>
                  <div className="p-5 pb-0">
                    <CardHeader title="Goals in this cycle" />
                  </div>
                  <GoalTable goals={a.goals} emptyText="No individual goals were set" />
                </Card>
              </div>

              <div className="space-y-6">
                <Card>
                  <CardHeader title="Summary" />
                  <DescriptionList
                    cols={1}
                    items={[
                      { label: 'Reviewer', value: a.manager?.name ?? '—' },
                      { label: 'Manager rating', value: <RatingValue value={a.manager_review?.rating} scale={a.cycle.rating_scale} /> },
                      {
                        label: 'Calibration',
                        value: a.calibration ? (
                          <span>
                            {a.calibration.original_rating} → <strong>{a.calibration.adjusted_rating}</strong>
                            <span className="block text-xs text-ink-muted">
                              “{a.calibration.note}” — {a.calibration.by_name}
                            </span>
                          </span>
                        ) : (
                          '—'
                        ),
                      },
                      { label: 'Final rating', value: <RatingValue value={a.final_rating} scale={a.cycle.rating_scale} /> },
                      { label: 'Signed off', value: a.signoff ? `${a.signoff.by_name} · ${formatDate(a.signoff.at)}` : '—' },
                      { label: 'Acknowledged', value: a.acknowledgement ? formatDate(a.acknowledgement.at) : '—' },
                    ]}
                  />
                </Card>
                {a.outcome && (
                  <Card>
                    <CardHeader title="Outcome" actions={<StatusBadge status={a.outcome.handoff_status} label={a.outcome.handoff_status === 'handed_off' ? `Handed to ${a.outcome.handoff_target === 'payroll' ? 'Payroll' : 'Core HR'}` : titleCase(a.outcome.handoff_status)} tone={a.outcome.handoff_status === 'handed_off' ? 'green' : 'gray'} />} />
                    <DescriptionList
                      cols={1}
                      items={[
                        { label: 'Type', value: titleCase(a.outcome.type) },
                        { label: 'Basis', value: a.outcome.basis },
                        { label: 'Effective', value: formatDate(a.outcome.effective_date) },
                        { label: 'PIP review', value: a.outcome.pip ? formatDate(a.outcome.pip.review_date) : null, hidden: !a.outcome.pip },
                      ]}
                    />
                  </Card>
                )}
                <Card>
                  <CardHeader title="History" />
                  <Timeline
                    items={a.history.map((h, i) => ({
                      id: `${i}`,
                      title: h.action,
                      meta: `${h.by_name} · ${formatDateTime(h.at)}`,
                      body: h.note,
                      tone: h.action.startsWith('Signed') || h.action.startsWith('Acknowledged') ? 'green' : undefined,
                    }))}
                  />
                </Card>
              </div>
            </div>

            {dialog === 'request' && <RequestFeedbackModal a={a} onClose={() => setDialog(null)} />}
            {dialog === 'outcome' && <OutcomeModal appraisal={a} onClose={() => setDialog(null)} />}
            <ConfirmDialog
              open={dialog === 'close'}
              onClose={() => setDialog(null)}
              title="Close 360 feedback?"
              message={pendingFb ? `${pendingFb} reviewer(s) have not responded. The decision will use the available feedback.` : 'All requested feedback has been received.'}
              confirmLabel="Close & move to calibration"
              loading={close.isPending}
              onConfirm={() => close.mutate(undefined)}
            />
            <ConfirmDialog
              open={dialog === 'signoff'}
              onClose={() => setDialog(null)}
              title="Sign off appraisal?"
              message={`Final rating ${a.calibration?.adjusted_rating ?? a.manager_review?.rating ?? '—'} will be released to ${a.employee?.name} for acknowledgement.`}
              confirmLabel="Sign off"
              tone="success"
              loading={signoff.isPending}
              onConfirm={() => signoff.mutate({})}
            />
            <Modal
              open={dialog === 'ack'}
              onClose={() => setDialog(null)}
              size="sm"
              title="Acknowledge appraisal"
              description="Acknowledging confirms you have seen your final rating. It does not mean you agree; you may raise an appeal through HR."
              footer={
                <>
                  <Button variant="outline" onClick={() => setDialog(null)}>
                    Cancel
                  </Button>
                  <Button loading={ack.isPending} onClick={() => ack.mutate({ comment: ackComment || undefined })}>
                    Acknowledge
                  </Button>
                </>
              }
            >
              <Field label="Comment (optional)">
                <Textarea value={ackComment} onChange={(e) => setAckComment(e.target.value)} />
              </Field>
            </Modal>
          </div>
        )}
      </QueryBlock>
    </div>
  );
}

function ActionButton({
  allowed,
  reason,
  children,
  icon,
  onClick,
  variant = 'outline',
  hideWhenSelf,
  hideWhenOthers,
}: {
  allowed: boolean;
  reason?: string;
  children: ReactNode;
  icon: ReactNode;
  onClick: () => void;
  variant?: 'outline' | 'primary' | 'success';
  hideWhenSelf?: boolean;
  hideWhenOthers?: boolean;
}) {
  if ((hideWhenSelf || hideWhenOthers) && !allowed) return null;
  return (
    <span title={allowed ? undefined : reason}>
      <Button variant={allowed ? (variant === 'outline' ? 'primary' : variant) : 'outline'} icon={icon} disabled={!allowed} onClick={onClick} aria-describedby={undefined}>
        {children}
      </Button>
    </span>
  );
}
