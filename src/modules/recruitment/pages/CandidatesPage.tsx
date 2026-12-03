import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { UserPlus, Users } from 'lucide-react';
import { Avatar, Button, DataTable, EmptyState, ErrorState, Field, FilterBar, PageHeader, SearchInput, Select, Skeleton, StatusBadge, Tabs, type Column } from '@/components/ui';
import { Can } from '@/auth/guards';
import { usePermissions } from '@/auth/store';
import { apiErrorMessage } from '@/lib/http';
import { formatDate } from '@/lib/utils';
import { useCandidates, useJobs, type CandidateListRow } from '../api';
import { PipelineBoard } from '../components/PipelineBoard';
import { AddCandidateModal } from '../components/AddCandidateModal';
import { CandidateFlags, RatingStars, SOURCE_OPTIONS, STAGE_LABEL, sourceLabel } from '../components/shared';

export default function CandidatesPage() {
  const nav = useNavigate();
  const { can } = usePermissions();
  const [tab, setTab] = useState(can('recruitment.view') ? 'board' : 'list');
  const [jobId, setJobId] = useState('');
  const [q, setQ] = useState('');
  const [source, setSource] = useState('');
  const [page, setPage] = useState(1);
  const [adding, setAdding] = useState(false);
  const jobs = useJobs({ page_size: 100 });
  const list = useCandidates({ q: q || undefined, source: source || undefined, page, page_size: 20 });

  const jobOptions = (jobs.data?.items ?? []).map((j) => ({ value: j.id, label: `${j.title} · ${j.application_count} (${j.status})` }));
  useEffect(() => {
    if (!jobId && jobs.data?.items.length) {
      const first = jobs.data.items.find((j) => j.status === 'published') ?? jobs.data.items[0]!;
      setJobId(first.id);
    }
  }, [jobs.data, jobId]);

  const columns: Column<CandidateListRow>[] = [
    {
      key: 'name',
      header: 'Candidate',
      cell: (c) => (
        <div className="flex items-center gap-3">
          <Avatar name={c.name} size="sm" />
          <div className="min-w-0">
            <p className="font-medium text-ink">{c.name}</p>
            <p className="truncate text-xs text-ink-muted">{c.current_role}</p>
          </div>
        </div>
      ),
    },
    { key: 'job', header: 'Latest application', cell: (c) => c.latest_application?.job_title ?? '—' },
    {
      key: 'stage',
      header: 'Stage',
      cell: (c) =>
        c.latest_application ? (
          <StatusBadge status={c.latest_application.status === 'active' ? c.latest_application.stage : c.latest_application.status} label={c.latest_application.status === 'active' ? STAGE_LABEL[c.latest_application.stage] : undefined} />
        ) : (
          '—'
        ),
    },
    { key: 'rating', header: 'Rating', cell: (c) => <RatingStars value={c.rating} /> },
    { key: 'source', header: 'Source', cell: (c) => sourceLabel(c.source) },
    { key: 'flags', header: 'Flags', cell: (c) => <CandidateFlags flags={{ duplicate: !!c.duplicate_of || !!c.latest_application?.flags.duplicate, rehire: !!c.prior_employee_id }} /> },
    { key: 'created', header: 'Added', cell: (c) => formatDate(c.created_at) },
  ];

  return (
    <div>
      <PageHeader
        title="Candidates"
        subtitle={can('recruitment.view') ? 'Pipeline board per job and the full candidate database.' : 'Candidates assigned to you for interview or for your department’s requisitions.'}
        actions={
          <Can permission="recruitment.manage">
            <Button icon={<UserPlus className="h-4 w-4" />} onClick={() => setAdding(true)}>
              Add candidate
            </Button>
          </Can>
        }
      />
      <Tabs
        className="mb-4"
        value={tab}
        onChange={setTab}
        tabs={[
          { key: 'board', label: 'Pipeline board' },
          { key: 'list', label: 'All candidates', count: list.data?.total },
        ]}
      />
      {tab === 'board' ? (
        <div>
          <FilterBar>
            <Field label="Job" className="w-full max-w-md">
              {jobs.isLoading ? <Skeleton className="h-9" /> : <Select value={jobId} onChange={(e) => setJobId(e.target.value)} options={jobOptions} placeholder={jobOptions.length ? undefined : 'No jobs'} />}
            </Field>
          </FilterBar>
          {jobs.isError ? (
            <ErrorState message={apiErrorMessage(jobs.error)} onRetry={() => jobs.refetch()} />
          ) : jobId ? (
            <PipelineBoard key={jobId} jobId={jobId} />
          ) : (
            !jobs.isLoading && <EmptyState icon={Users} title="No jobs yet" description="Publish a job posting to start building a pipeline." />
          )}
        </div>
      ) : (
        <>
          <FilterBar>
            <SearchInput value={q} onChange={(v) => { setQ(v); setPage(1); }} placeholder="Search name, email, phone" className="w-72" />
            <Select value={source} onChange={(e) => { setSource(e.target.value); setPage(1); }} options={SOURCE_OPTIONS} placeholder="All sources" className="w-48" />
          </FilterBar>
          <DataTable
            columns={columns}
            rows={list.data?.items}
            rowKey={(c) => c.id}
            loading={list.isLoading}
            error={list.isError ? apiErrorMessage(list.error) : null}
            onRetry={() => list.refetch()}
            onRowClick={(c) => nav(`/recruitment/candidates/${c.id}`)}
            page={page}
            pageSize={20}
            total={list.data?.total}
            onPageChange={setPage}
            empty={<EmptyState icon={Users} title="No candidates found" description={q || source ? 'Try clearing the filters.' : 'Applications from the careers portal appear here.'} />}
          />
        </>
      )}
      <AddCandidateModal open={adding} onClose={() => setAdding(false)} jobId={tab === 'board' ? jobId : undefined} />
    </div>
  );
}
