import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Award } from 'lucide-react';
import { Alert, Badge, Button, Card, CardHeader, DataTable, EmptyState, Field, Modal, PageHeader, Select, StatusBadge, Tabs, Textarea } from '@/components/ui';
import { usePermissions } from '@/auth/store';
import { daysUntil, formatDate, titleCase } from '@/lib/utils';
import { useOutcomes, usePipOutcome, useTeamAppraisals } from '../api';
import { RatingValue } from '../components/shared';
import type { Outcome } from '../types';

function PipModal({ o, onClose }: { o: Outcome; onClose: () => void }) {
  const [outcome, setOutcome] = useState<'improved' | 'closed' | 'escalated'>('improved');
  const [note, setNote] = useState('');
  const m = usePipOutcome(onClose);
  return (
    <Modal
      open
      onClose={onClose}
      size="sm"
      title="Close PIP"
      description={`${o.employee?.name} · review ${formatDate(o.pip?.review_date)}`}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button variant={outcome === 'escalated' ? 'danger' : 'primary'} disabled={note.trim().length < 3} loading={m.isPending} onClick={() => m.mutate({ id: o.id, outcome, note })}>
            Record outcome
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <p className="text-sm text-ink-soft">{o.pip?.objectives}</p>
        <Field label="Outcome" required>
          <Select
            value={outcome}
            onChange={(e) => setOutcome(e.target.value as typeof outcome)}
            options={[
              { value: 'improved', label: 'Improved — objectives met' },
              { value: 'closed', label: 'Closed' },
              { value: 'escalated', label: 'Escalated — no improvement' },
            ]}
          />
        </Field>
        <Field label="Note" required>
          <Textarea value={note} onChange={(e) => setNote(e.target.value)} />
        </Field>
      </div>
    </Modal>
  );
}

const HANDOFF_LABEL = (o: Outcome) =>
  o.handoff_status === 'handed_off' ? `Handed to ${o.handoff_target === 'payroll' ? 'Payroll' : 'Core HR'}` : o.handoff_status === 'not_applicable' ? 'Internal' : titleCase(o.handoff_status);

export default function OutcomesPage() {
  const nav = useNavigate();
  const { can } = usePermissions();
  const [type, setType] = useState('');
  const list = useOutcomes({ type });
  const pending = useTeamAppraisals({ page_size: 200 });
  const toProduce = (pending.data?.items ?? []).filter((a) => ['acknowledgement', 'completed'].includes(a.stage) && !a.outcome_id && a.cycle_status !== 'locked');
  const [pip, setPip] = useState<Outcome | null>(null);
  const hr = can('performance.manage');

  return (
    <div>
      <PageHeader title="Outcomes" subtitle="Increment, promotion and PIP recommendations with hand-off status. Pay is computed by Payroll, never here." />
      {hr && toProduce.length > 0 && (
        <Card className="mb-6">
          <CardHeader title={`${toProduce.length} signed-off appraisal(s) awaiting an outcome`} />
          <ul className="divide-y divide-slate-100">
            {toProduce.slice(0, 8).map((a) => (
              <li key={a.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
                <span>
                  {a.employee?.name} <span className="text-xs text-ink-muted">· {a.cycle_name}</span>
                </span>
                <span className="flex items-center gap-3">
                  <RatingValue value={a.final_rating} />
                  <Button size="sm" variant="outline" icon={<Award className="h-3.5 w-3.5" />} onClick={() => nav(`/performance/appraisals/${a.id}`)}>
                    Produce outcome
                  </Button>
                </span>
              </li>
            ))}
          </ul>
        </Card>
      )}
      <Tabs
        className="mb-4"
        value={type}
        onChange={setType}
        tabs={[
          { key: '', label: 'All' },
          { key: 'increment', label: 'Increments' },
          { key: 'promotion', label: 'Promotions' },
          { key: 'pip', label: 'PIPs' },
        ]}
      />
      <Alert className="mb-4">Sensitive outcomes (low ratings, PIPs) are restricted to the manager and HR chain.</Alert>
      <DataTable<Outcome>
        rows={list.data?.items}
        loading={list.isLoading}
        error={list.error ? 'Could not load outcomes' : null}
        onRetry={() => list.refetch()}
        rowKey={(o) => o.id}
        empty={<EmptyState title="No outcomes recorded" description="Outcomes are produced from signed-off appraisals." />}
        columns={[
          { key: 'e', header: 'Employee', cell: (o) => <Link className="font-medium text-ink hover:text-brand-700" to={`/performance/appraisals/${o.appraisal_id}`}>{o.employee?.name}</Link> },
          { key: 'c', header: 'Cycle', cell: (o) => <span className="text-xs">{o.cycle_name}</span> },
          { key: 't', header: 'Type', cell: (o) => <Badge tone={o.type === 'pip' ? 'red' : o.type === 'promotion' ? 'purple' : 'blue'}>{o.type === 'pip' ? 'PIP' : titleCase(o.type)}</Badge> },
          { key: 'r', header: 'Rating', cell: (o) => <span><RatingValue value={o.final_rating} /> <span className="block text-xs text-ink-muted">{o.rating_band}</span></span> },
          { key: 'b', header: 'Basis', cell: (o) => <span className="block max-w-xs text-xs">{o.basis}{o.proposed_designation ? ` · ${o.proposed_designation}${o.proposed_grade ? ` (${o.proposed_grade})` : ''}` : ''}</span> },
          { key: 'd', header: 'Effective', cell: (o) => formatDate(o.effective_date) },
          { key: 'h', header: 'Hand-off', cell: (o) => <StatusBadge status={o.handoff_status} label={HANDOFF_LABEL(o)} tone={o.handoff_status === 'handed_off' ? 'green' : o.handoff_status === 'failed' ? 'red' : 'gray'} /> },
          {
            key: 'p',
            header: 'PIP',
            cell: (o) => {
              if (!o.pip) return '—';
              if (o.pip.outcome) return <StatusBadge status={o.pip.outcome === 'escalated' ? 'flagged' : 'completed'} label={titleCase(o.pip.outcome)} />;
              const d = daysUntil(o.pip.review_date) ?? 0;
              return (
                <div className="flex flex-col items-start gap-1">
                  <span className={d < 0 ? 'text-xs font-semibold text-red-700' : 'text-xs'}>Review {formatDate(o.pip.review_date)}{d < 0 ? ' · overdue' : ''}</span>
                  {hr && (
                    <Button size="sm" variant="outline" onClick={() => setPip(o)}>
                      Close PIP
                    </Button>
                  )}
                </div>
              );
            },
          },
        ]}
      />
      {pip && <PipModal o={pip} onClose={() => setPip(null)} />}
    </div>
  );
}
