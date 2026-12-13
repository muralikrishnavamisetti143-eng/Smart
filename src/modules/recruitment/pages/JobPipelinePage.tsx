import { careersUrl } from '@/auth/store';
import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ArrowLeft, ExternalLink, UserPlus } from 'lucide-react';
import { Badge, Button, Card, ConfirmDialog, DescriptionList, ErrorState, PageHeader, StatusBadge } from '@/components/ui';
import { Can } from '@/auth/guards';
import { apiErrorMessage } from '@/lib/http';
import { formatDate, titleCase } from '@/lib/utils';
import { useCloseJob, useJob, usePublishJob } from '../api';
import { PipelineBoard } from '../components/PipelineBoard';
import { AddCandidateModal } from '../components/AddCandidateModal';
import { CHANNEL_OPTIONS, PageSkeleton } from '../components/shared';

export default function JobPipelinePage() {
  const { id } = useParams();
  const q = useJob(id);
  const publish = usePublishJob();
  const close = useCloseJob();
  const [adding, setAdding] = useState(false);
  const [confirm, setConfirm] = useState<'publish' | 'close' | null>(null);
  const [showDetails, setShowDetails] = useState(false);

  if (q.isLoading) return <PageSkeleton rows={1} />;
  if (q.isError) return <ErrorState message={apiErrorMessage(q.error)} onRetry={() => q.refetch()} />;
  const j = q.data!;

  return (
    <div>
      <PageHeader
        breadcrumbs={
          <Link to="/recruitment/jobs" className="inline-flex items-center gap-1 hover:text-ink">
            <ArrowLeft className="h-3 w-3" /> Job postings
          </Link>
        }
        title={
          <span className="flex flex-wrap items-center gap-3">
            {j.title} <StatusBadge status={j.status} />
          </span>
        }
        subtitle={`${j.req_no ?? ''} · ${j.department_name ?? ''} · ${j.visibility === 'public' ? 'Public' : 'Internal'} · closes ${formatDate(j.closing_at)}`}
        actions={
          <>
            {j.status === 'published' && j.visibility === 'public' && (
              <a href={careersUrl(j.slug)} target="_blank" rel="noreferrer">
                <Button variant="outline" icon={<ExternalLink className="h-4 w-4" />}>
                  Careers page
                </Button>
              </a>
            )}
            <Can permission="recruitment.jobs.publish">
              {j.status === 'draft' && <Button onClick={() => setConfirm('publish')}>Publish</Button>}
              {j.status === 'published' && (
                <Button variant="outline" onClick={() => setConfirm('close')}>
                  Close posting
                </Button>
              )}
            </Can>
            <Can permission="recruitment.manage">
              <Button icon={<UserPlus className="h-4 w-4" />} onClick={() => setAdding(true)} disabled={j.status === 'closed'}>
                Add candidate
              </Button>
            </Can>
          </>
        }
      />
      <Card className="mb-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap gap-1.5">
            <Badge tone="blue">{titleCase(j.employment_type)}</Badge>
            <Badge>{j.headcount} opening{j.headcount > 1 ? 's' : ''}</Badge>
            {j.channels.map((c) => (
              <Badge key={c} tone="gray">
                {CHANNEL_OPTIONS.find((o) => o.value === c)?.label ?? c}
              </Badge>
            ))}
          </div>
          <Button variant="ghost" size="sm" onClick={() => setShowDetails((s) => !s)} aria-expanded={showDetails}>
            {showDetails ? 'Hide' : 'Show'} job details
          </Button>
        </div>
        {showDetails && (
          <div className="mt-4 space-y-4 border-t border-slate-100 pt-4">
            <DescriptionList
              items={[
                { label: 'Location', value: j.location },
                { label: 'Published', value: formatDate(j.published_at) },
                { label: 'Closing date', value: formatDate(j.closing_at) },
                { label: 'Requisition', value: <Link className="text-brand-700 hover:underline" to={`/recruitment/requisitions/${j.requisition_id}`}>{j.req_no}</Link> },
              ]}
              cols={3}
            />
            <p className="whitespace-pre-line text-sm text-ink-soft">{j.description}</p>
            {j.requirements && (
              <ul className="list-inside list-disc text-sm text-ink-soft">
                {j.requirements.split('\n').filter(Boolean).map((r) => (
                  <li key={r}>{r}</li>
                ))}
              </ul>
            )}
          </div>
        )}
      </Card>

      <PipelineBoard jobId={j.id} />

      <AddCandidateModal open={adding} onClose={() => setAdding(false)} jobId={j.id} />
      <ConfirmDialog
        open={!!confirm}
        onClose={() => setConfirm(null)}
        title={confirm === 'publish' ? 'Publish this posting?' : 'Close this posting?'}
        message={confirm === 'publish' ? 'It becomes visible on the selected channels until the closing date.' : 'No new applications will be accepted.'}
        confirmLabel={confirm === 'publish' ? 'Publish' : 'Close posting'}
        tone={confirm === 'close' ? 'danger' : 'primary'}
        loading={publish.isPending || close.isPending}
        onConfirm={async () => {
          try {
            if (confirm === 'publish') await publish.mutateAsync(j.id);
            else await close.mutateAsync(j.id);
          } finally {
            setConfirm(null);
          }
        }}
      />
    </div>
  );
}
