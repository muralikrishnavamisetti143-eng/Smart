import { useState } from 'react';
import { Alert, Button, Field, Modal, Textarea } from '@/components/ui';
import { apiErrorMessage } from '@/lib/http';
import { cn, formatDateTime } from '@/lib/utils';
import { useSubmitFeedback } from '../api';
import { FEEDBACK_CRITERIA, type Interview, type Recommendation } from '../types';

const SCALE = [
  { v: 1, l: 'Poor' },
  { v: 2, l: 'Below' },
  { v: 3, l: 'Meets' },
  { v: 4, l: 'Strong' },
  { v: 5, l: 'Outstanding' },
];

export function FeedbackModal({ open, onClose, interview }: { open: boolean; onClose: () => void; interview: Interview }) {
  const [scores, setScores] = useState<Record<string, number>>({});
  const [recommendation, setRecommendation] = useState<Recommendation | ''>('');
  const [comments, setComments] = useState('');
  const [error, setError] = useState<string | null>(null);
  const submit = useSubmitFeedback();

  const complete = FEEDBACK_CRITERIA.every((c) => scores[c.key]) && !!recommendation && comments.trim().length >= 5;

  const onSubmit = async () => {
    if (!complete || !recommendation) {
      setError('Score every criterion, choose a recommendation and add comments (min 5 characters).');
      return;
    }
    try {
      await submit.mutateAsync({ id: interview.id, data: { scores, comments: comments.trim(), recommendation } });
      onClose();
    } catch (e) {
      setError(apiErrorMessage(e));
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      size="lg"
      title={`Interview feedback — ${interview.candidate_name}`}
      description={`${interview.round} · ${interview.job_title} · ${formatDateTime(interview.scheduled_at)}`}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={onSubmit} loading={submit.isPending} disabled={!complete}>
            Submit feedback
          </Button>
        </>
      }
    >
      <div className="space-y-5">
        {error && <Alert tone="red">{error}</Alert>}
        <Alert tone="blue">Your feedback is visible only to you and HR until the recruiter consolidates it. It cannot be edited after submission.</Alert>
        {FEEDBACK_CRITERIA.map((c) => (
          <fieldset key={c.key}>
            <legend className="mb-1.5 text-xs font-medium text-ink-soft">
              {c.label} <span className="text-red-500">*</span>
            </legend>
            <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label={c.label}>
              {SCALE.map((s) => (
                <button
                  key={s.v}
                  type="button"
                  role="radio"
                  aria-checked={scores[c.key] === s.v}
                  onClick={() => setScores((x) => ({ ...x, [c.key]: s.v }))}
                  className={cn(
                    'rounded-lg border px-3 py-1.5 text-xs font-medium transition',
                    scores[c.key] === s.v ? 'border-brand-600 bg-brand-600 text-white' : 'border-slate-300 bg-white text-ink-soft hover:border-brand-300',
                  )}
                >
                  {s.v} · {s.l}
                </button>
              ))}
            </div>
          </fieldset>
        ))}
        <fieldset>
          <legend className="mb-1.5 text-xs font-medium text-ink-soft">
            Recommendation <span className="text-red-500">*</span>
          </legend>
          <div className="flex gap-2" role="radiogroup" aria-label="Recommendation">
            {(['proceed', 'hold', 'reject'] as const).map((r) => (
              <button
                key={r}
                type="button"
                role="radio"
                aria-checked={recommendation === r}
                onClick={() => setRecommendation(r)}
                className={cn(
                  'flex-1 rounded-lg border px-3 py-2 text-sm font-medium capitalize transition',
                  recommendation === r
                    ? r === 'proceed'
                      ? 'border-emerald-600 bg-emerald-600 text-white'
                      : r === 'hold'
                        ? 'border-amber-500 bg-amber-500 text-white'
                        : 'border-red-600 bg-red-600 text-white'
                    : 'border-slate-300 bg-white text-ink-soft hover:bg-slate-50',
                )}
              >
                {r}
              </button>
            ))}
          </div>
        </fieldset>
        <Field label="Comments" required>
          <Textarea rows={4} value={comments} onChange={(e) => setComments(e.target.value)} placeholder="Evidence for your scores — strengths, gaps, clinical scenarios discussed…" />
        </Field>
      </div>
    </Modal>
  );
}
