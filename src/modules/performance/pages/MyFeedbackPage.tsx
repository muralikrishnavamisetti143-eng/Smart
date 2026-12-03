import { useState } from 'react';
import { MessageSquare } from 'lucide-react';
import { Alert, Avatar, Button, Card, Checkbox, EmptyState, Field, Modal, PageHeader, StatusBadge, Textarea } from '@/components/ui';
import { formatDate } from '@/lib/utils';
import { useMyFeedbackRequests, useSubmitFeedback } from '../api';
import { AnonymityIndicator, QueryBlock, RatingPicker } from '../components/shared';
import type { MyFeedbackRequest, Scores } from '../types';

function GiveFeedbackModal({ req, onClose }: { req: MyFeedbackRequest; onClose: () => void }) {
  const [scores, setScores] = useState<Scores>({});
  const [comments, setComments] = useState('');
  const [anon, setAnon] = useState(req.anonymous_default);
  const m = useSubmitFeedback(onClose);
  const complete = req.criteria.every((c) => typeof scores[c.id] === 'number') && comments.trim().length >= 10;
  return (
    <Modal
      open
      onClose={onClose}
      size="lg"
      title={`Feedback for ${req.subject?.name}`}
      description={req.cycle_name}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button disabled={!complete} loading={m.isPending} onClick={() => m.mutate({ appraisal_id: req.appraisal_id, scores, comments, anonymous: anon })}>
            Submit feedback
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <div className="flex flex-wrap items-center gap-2">
          <AnonymityIndicator anonymous={anon} />
        </div>
        {anon ? (
          <Alert>Your name is not shown to {req.subject?.name} or their manager. They see consolidated themes only. HR can access reviewer identity for audit purposes.</Alert>
        ) : (
          <Alert tone="amber">This feedback will be shown with your name.</Alert>
        )}
        {req.criteria.map((c) => (
          <div key={c.id} className="grid grid-cols-1 gap-2 sm:grid-cols-3 sm:items-center">
            <p className="text-sm font-medium text-ink">{c.name}</p>
            <div className="sm:col-span-2">
              <RatingPicker label={c.name} scale={req.rating_scale} value={scores[c.id]} onChange={(v) => setScores((s) => ({ ...s, [c.id]: v }))} />
            </div>
          </div>
        ))}
        <Field label="Comments" required hint="Specific, constructive examples (min 10 characters)">
          <Textarea rows={4} value={comments} onChange={(e) => setComments(e.target.value)} />
        </Field>
        {!req.anonymous_default && <Checkbox checked={anon} onChange={(e) => setAnon(e.target.checked)} label="Submit anonymously" />}
      </div>
    </Modal>
  );
}

export default function MyFeedbackPage() {
  const q = useMyFeedbackRequests();
  const [give, setGive] = useState<MyFeedbackRequest | null>(null);
  const pending = (q.data ?? []).filter((r) => r.status === 'requested');
  const done = (q.data ?? []).filter((r) => r.status === 'submitted');

  return (
    <div>
      <PageHeader title="360 feedback" subtitle="Feedback colleagues have asked you to give" />
      <QueryBlock isLoading={q.isLoading} error={q.error} onRetry={() => q.refetch()}>
        <div className="space-y-6">
          <Card>
            <h2 className="mb-3 text-sm font-semibold text-ink">Requested from you ({pending.length})</h2>
            {pending.length === 0 ? (
              <EmptyState title="No pending feedback requests" icon={MessageSquare} />
            ) : (
              <ul className="divide-y divide-slate-100">
                {pending.map((r) => {
                  const closed = r.cycle_status === 'locked' || r.cycle_status === 'closed';
                  return (
                    <li key={r.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
                      <div className="flex items-center gap-3">
                        <Avatar name={r.subject?.name} />
                        <div>
                          <p className="text-sm font-medium text-ink">{r.subject?.name}</p>
                          <p className="text-xs text-ink-muted">
                            {r.subject?.designation} · {r.cycle_name} · due {formatDate(r.due_date)}
                          </p>
                        </div>
                      </div>
                      <div className="flex items-center gap-2">
                        <AnonymityIndicator anonymous={r.anonymous_default} />
                        <Button size="sm" disabled={closed} onClick={() => setGive(r)}>
                          Give feedback
                        </Button>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </Card>
          <Card>
            <h2 className="mb-3 text-sm font-semibold text-ink">Submitted ({done.length})</h2>
            {done.length === 0 ? (
              <p className="text-sm text-ink-muted">Nothing submitted yet.</p>
            ) : (
              <ul className="divide-y divide-slate-100">
                {done.map((r) => (
                  <li key={r.id} className="flex items-center justify-between py-2 text-sm">
                    <span>
                      {r.subject?.name} <span className="text-xs text-ink-muted">· {r.cycle_name}</span>
                    </span>
                    <StatusBadge status="submitted" label={`Submitted ${formatDate(r.submitted_at)}`} tone="green" />
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>
      </QueryBlock>
      {give && <GiveFeedbackModal req={give} onClose={() => setGive(null)} />}
    </div>
  );
}
