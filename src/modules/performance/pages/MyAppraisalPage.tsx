import { useNavigate } from 'react-router-dom';
import { ArrowRight, ClipboardCheck } from 'lucide-react';
import { Alert, Button, Card, CardHeader, DataTable, EmptyState, PageHeader, Stepper } from '@/components/ui';
import { formatDate } from '@/lib/utils';
import { useCycles, useMyAppraisals } from '../api';
import { CycleStatusBadge, QueryBlock, RatingValue, StageBadge } from '../components/shared';
import { APPRAISAL_STAGES, STAGE_LABELS, type Appraisal } from '../types';

const STEPS = ['Self', 'Manager', '360', 'Calibration', 'Sign-off', 'Acknowledge'];

export default function MyAppraisalPage() {
  const nav = useNavigate();
  const q = useMyAppraisals();
  const cycles = useCycles();
  const current = (q.data ?? []).filter((a) => a.cycle_status !== 'locked' && a.stage !== 'completed');
  const history = (q.data ?? []).filter((a) => !current.includes(a));

  return (
    <div>
      <PageHeader title="My appraisal" subtitle="Self-assessment, final rating, acknowledgement and history" />
      <QueryBlock isLoading={q.isLoading} error={q.error} onRetry={() => q.refetch()}>
        <div className="space-y-6">
          {current.length === 0 ? (
            <Card>
              <EmptyState title="No appraisal in progress" description="You'll be notified when a cycle starts." icon={ClipboardCheck} />
            </Card>
          ) : (
            current.map((a) => {
              const cy = cycles.data?.find((c) => c.id === a.cycle_id);
              const idx = APPRAISAL_STAGES.indexOf(a.stage);
              return (
                <Card key={a.id}>
                  <CardHeader
                    title={a.cycle_name}
                    subtitle={`Reviewer: ${a.manager?.name ?? '—'}`}
                    actions={
                      <>
                        {a.cycle_status && <CycleStatusBadge status={a.cycle_status} />}
                        <StageBadge stage={a.stage} />
                      </>
                    }
                  />
                  <Stepper steps={STEPS} current={Math.min(idx, STEPS.length)} />
                  {a.stage === 'self' && (
                    <Alert tone="amber" className="mt-4" title="Your self-assessment is due">
                      {cy ? `Please submit by ${formatDate(cy.stage_dates.self_due)}.` : null} Your manager cannot start the review until you submit.
                    </Alert>
                  )}
                  {a.stage === 'acknowledgement' && (
                    <Alert tone="green" className="mt-4" title="Your rating is available">
                      Final rating <RatingValue value={a.final_rating} scale={cy?.rating_scale} /> — please review and acknowledge.
                    </Alert>
                  )}
                  {idx > 0 && idx < 5 && <p className="mt-4 text-sm text-ink-muted">Currently with: {STAGE_LABELS[a.stage]}. You'll be notified when your rating is available.</p>}
                  <div className="mt-4">
                    <Button icon={<ArrowRight className="h-4 w-4" />} onClick={() => nav(`/performance/appraisals/${a.id}`)}>
                      {a.stage === 'self' ? 'Start self-assessment' : a.stage === 'acknowledgement' ? 'Review & acknowledge' : 'Open appraisal'}
                    </Button>
                  </div>
                </Card>
              );
            })
          )}
          <div>
            <h2 className="mb-3 text-sm font-semibold text-ink">Appraisal history</h2>
            <DataTable<Appraisal>
              rows={history}
              rowKey={(a) => a.id}
              onRowClick={(a) => nav(`/performance/appraisals/${a.id}`)}
              empty={<EmptyState title="No past appraisals" />}
              columns={[
                { key: 'c', header: 'Cycle', cell: (a) => <span className="font-medium text-ink">{a.cycle_name}</span> },
                { key: 's', header: 'Stage', cell: (a) => <StageBadge stage={a.stage} /> },
                { key: 'r', header: 'Final rating', cell: (a) => <RatingValue value={a.final_rating} scale={cycles.data?.find((c) => c.id === a.cycle_id)?.rating_scale} /> },
                { key: 'm', header: 'Reviewer', cell: (a) => a.manager?.name ?? '—' },
                { key: 'd', header: 'Signed off', cell: (a) => formatDate(a.signoff?.at) },
              ]}
            />
          </div>
        </div>
      </QueryBlock>
    </div>
  );
}
