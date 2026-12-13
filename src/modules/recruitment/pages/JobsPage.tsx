import { careersUrl } from '@/auth/store';
import { useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Briefcase, ExternalLink, Globe, Lock, Plus } from 'lucide-react';
import {
  Alert,
  Badge,
  Button,
  Checkbox,
  ConfirmDialog,
  DataTable,
  Drawer,
  EmptyState,
  Field,
  FilterBar,
  FormGrid,
  Input,
  PageHeader,
  SearchInput,
  Select,
  StatusBadge,
  Tabs,
  Textarea,
  type Column,
} from '@/components/ui';
import { Can } from '@/auth/guards';
import { usePermissions } from '@/auth/store';
import { apiErrorCode, apiErrorMessage } from '@/lib/http';
import { dayjs, formatDate } from '@/lib/utils';
import { useCloseJob, useCreateJob, useJobs, usePublishJob, useRequisitions } from '../api';
import type { JobInput, JobPosting, JobVisibility } from '../types';
import { CHANNEL_OPTIONS, fieldErrors } from '../components/shared';

export default function JobsPage() {
  const nav = useNavigate();
  const [sp, setSp] = useSearchParams();
  const { can } = usePermissions();
  const [tab, setTab] = useState('published');
  const [q, setQ] = useState('');
  const [formReq, setFormReq] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<{ job: JobPosting; kind: 'publish' | 'close' } | null>(null);
  const list = useJobs({ status: tab === 'all' ? undefined : tab, q: q || undefined, page_size: 100 });
  const publish = usePublishJob();
  const close = useCloseJob();

  useEffect(() => {
    const n = sp.get('new');
    if (n !== null) {
      setFormReq(n || '');
      sp.delete('new');
      setSp(sp, { replace: true });
    }
  }, [sp, setSp]);

  const columns: Column<JobPosting>[] = [
    {
      key: 'title',
      header: 'Job',
      cell: (j) => (
        <div>
          <p className="font-medium text-ink">{j.title}</p>
          <p className="text-xs text-ink-muted">
            {j.req_no} · {j.department_name}
          </p>
        </div>
      ),
    },
    {
      key: 'vis',
      header: 'Visibility',
      cell: (j) =>
        j.visibility === 'public' ? (
          <Badge tone="teal" icon={<Globe className="h-3 w-3" aria-hidden />}>
            Public
          </Badge>
        ) : (
          <Badge tone="gray" icon={<Lock className="h-3 w-3" aria-hidden />}>
            Internal
          </Badge>
        ),
    },
    { key: 'apps', header: 'Applications', align: 'center', cell: (j) => j.application_count },
    { key: 'hc', header: 'Openings', align: 'center', cell: (j) => j.headcount },
    {
      key: 'closing',
      header: 'Closing',
      cell: (j) => (
        <span className={j.status === 'published' && j.closing_at && dayjs(j.closing_at).diff(dayjs(), 'day') <= 7 ? 'font-medium text-amber-700' : undefined}>{formatDate(j.closing_at)}</span>
      ),
    },
    { key: 'status', header: 'Status', cell: (j) => <StatusBadge status={j.status} /> },
    {
      key: 'actions',
      header: '',
      align: 'right',
      cell: (j) => (
        <div className="flex justify-end gap-1.5" onClick={(e) => e.stopPropagation()}>
          {j.status === 'published' && j.visibility === 'public' && (
            <a href={careersUrl(j.slug)} target="_blank" rel="noreferrer" className="inline-flex h-8 items-center gap-1 rounded-lg px-2 text-xs text-ink-soft hover:bg-slate-100" aria-label="View on careers page">
              <ExternalLink className="h-3.5 w-3.5" />
            </a>
          )}
          {can('recruitment.jobs.publish') && j.status === 'draft' && (
            <Button size="sm" onClick={() => setConfirm({ job: j, kind: 'publish' })}>
              Publish
            </Button>
          )}
          {can('recruitment.jobs.publish') && j.status === 'published' && (
            <Button size="sm" variant="outline" onClick={() => setConfirm({ job: j, kind: 'close' })}>
              Close
            </Button>
          )}
        </div>
      ),
    },
  ];

  return (
    <div>
      <PageHeader
        title="Job postings"
        subtitle="Publish approved requisitions to the careers page (public) or internally."
        actions={
          <Can permission="recruitment.jobs.publish">
            <Button icon={<Plus className="h-4 w-4" />} onClick={() => setFormReq('')}>
              New job posting
            </Button>
          </Can>
        }
      />
      <Tabs
        className="mb-4"
        value={tab}
        onChange={setTab}
        tabs={[
          { key: 'published', label: 'Published' },
          { key: 'draft', label: 'Drafts' },
          { key: 'closed', label: 'Closed' },
          { key: 'all', label: 'All' },
        ]}
      />
      <FilterBar>
        <SearchInput value={q} onChange={setQ} placeholder="Search jobs" className="w-64" />
      </FilterBar>
      <DataTable
        columns={columns}
        rows={list.data?.items}
        rowKey={(j) => j.id}
        loading={list.isLoading}
        error={list.isError ? apiErrorMessage(list.error) : null}
        onRetry={() => list.refetch()}
        onRowClick={(j) => nav(`/recruitment/jobs/${j.id}/pipeline`)}
        empty={
          <EmptyState
            icon={Briefcase}
            title="No job postings here"
            description="Create a posting from an approved requisition."
            action={
              <Can permission="recruitment.jobs.publish">
                <Button size="sm" onClick={() => setFormReq('')}>
                  New job posting
                </Button>
              </Can>
            }
          />
        }
      />
      {formReq !== null && <JobForm requisitionId={formReq} onClose={() => setFormReq(null)} onCreated={(j) => nav(`/recruitment/jobs/${j.id}/pipeline`)} />}
      <ConfirmDialog
        open={!!confirm}
        onClose={() => setConfirm(null)}
        title={confirm?.kind === 'publish' ? `Publish “${confirm.job.title}”?` : `Close “${confirm?.job.title}”?`}
        message={
          confirm?.kind === 'publish'
            ? confirm.job.visibility === 'public'
              ? 'The job will appear on the public careers page until the closing date.'
              : 'The job will be visible to internal staff only.'
            : 'No new applications will be accepted. Candidates already in the pipeline are not affected.'
        }
        confirmLabel={confirm?.kind === 'publish' ? 'Publish' : 'Close posting'}
        tone={confirm?.kind === 'publish' ? 'primary' : 'danger'}
        loading={publish.isPending || close.isPending}
        onConfirm={async () => {
          if (!confirm) return;
          try {
            if (confirm.kind === 'publish') await publish.mutateAsync(confirm.job.id);
            else await close.mutateAsync(confirm.job.id);
          } finally {
            setConfirm(null);
          }
        }}
      />
    </div>
  );
}

function JobForm({ requisitionId, onClose, onCreated }: { requisitionId: string; onClose: () => void; onCreated: (j: JobPosting) => void }) {
  const reqs = useRequisitions({ page_size: 100 });
  const create = useCreateJob();
  const publish = usePublishJob();
  const [form, setForm] = useState<JobInput>({
    requisition_id: requisitionId,
    title: '',
    description: '',
    requirements: '',
    location: '',
    channels: ['careers_page'],
    visibility: 'public',
    closing_at: dayjs().add(30, 'day').format('YYYY-MM-DD'),
  });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<{ code?: string; msg: string } | null>(null);
  const selected = reqs.data?.items.find((r) => r.id === form.requisition_id);

  useEffect(() => {
    if (selected && !form.title) {
      setForm((f) => ({
        ...f,
        title: selected.title,
        location: selected.facility_name ?? '',
        requirements: selected.required_credentials.join('\n'),
        description: `${selected.justification}\n\n`,
      }));
    }
  }, [selected, form.title]);

  const set = <K extends keyof JobInput>(k: K, v: JobInput[K]) => setForm((f) => ({ ...f, [k]: v }));

  const submit = async (andPublish: boolean) => {
    const fe: Record<string, string> = {};
    if (!form.requisition_id) fe.requisition_id = 'Choose an approved requisition';
    if (form.title.trim().length < 3) fe.title = 'Required';
    if (form.description.trim().length < 20) fe.description = 'At least 20 characters';
    if (!form.closing_at) fe.closing_at = 'Required';
    else if (form.closing_at < dayjs().format('YYYY-MM-DD')) fe.closing_at = 'Closing date cannot be in the past';
    if (!form.channels.length) fe.channels = 'Pick at least one channel';
    setErrors(fe);
    if (Object.keys(fe).length) return;
    setFormError(null);
    try {
      const j = await create.mutateAsync(form);
      if (andPublish) await publish.mutateAsync(j.id);
      onCreated(j);
      onClose();
    } catch (e) {
      setErrors(fieldErrors(e));
      setFormError({ code: apiErrorCode(e), msg: apiErrorMessage(e) });
    }
  };

  return (
    <Drawer
      open
      onClose={onClose}
      width="lg"
      title="New job posting"
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="secondary" onClick={() => submit(false)} loading={create.isPending && !publish.isPending}>
            Save draft
          </Button>
          <Button onClick={() => submit(true)} loading={publish.isPending} disabled={!!selected && !['approved', 'open'].includes(selected.status)}>
            Create &amp; publish
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        {formError && (
          <Alert tone="red" title={formError.code === 'REQUISITION_NOT_APPROVED' ? 'Requisition not approved' : undefined}>
            {formError.msg}
          </Alert>
        )}
        <Field label="Requisition" required error={errors.requisition_id} hint="Only approved requisitions can be published.">
          <Select
            value={form.requisition_id}
            onChange={(e) => setForm((f) => ({ ...f, requisition_id: e.target.value, title: '' }))}
            placeholder="Select requisition"
            options={(reqs.data?.items ?? [])
              .filter((r) => !['closed', 'filled'].includes(r.status))
              .map((r) => ({ value: r.id, label: `${r.req_no} · ${r.title} (${r.status.replace('_', ' ')})`, disabled: !['approved', 'open'].includes(r.status) }))}
          />
        </Field>
        {selected && !['approved', 'open'].includes(selected.status) && (
          <Alert tone="amber" title="REQUISITION_NOT_APPROVED">
            {selected.req_no} is {selected.status.replace('_', ' ')}. Publishing is blocked until it is approved.
          </Alert>
        )}
        <Field label="Job title" required error={errors.title}>
          <Input value={form.title} onChange={(e) => set('title', e.target.value)} invalid={!!errors.title} />
        </Field>
        <Field label="Description" required error={errors.description}>
          <Textarea rows={5} value={form.description} onChange={(e) => set('description', e.target.value)} invalid={!!errors.description} />
        </Field>
        <Field label="Requirements" hint="One per line — shown as a bullet list on the careers page.">
          <Textarea rows={4} value={form.requirements} onChange={(e) => set('requirements', e.target.value)} />
        </Field>
        <FormGrid>
          <Field label="Location">
            <Input value={form.location} onChange={(e) => set('location', e.target.value)} />
          </Field>
          <Field label="Closing date" required error={errors.closing_at}>
            <Input type="date" value={form.closing_at} min={dayjs().format('YYYY-MM-DD')} onChange={(e) => set('closing_at', e.target.value)} invalid={!!errors.closing_at} />
          </Field>
          <Field label="Visibility" required>
            <Select
              value={form.visibility}
              onChange={(e) => set('visibility', e.target.value as JobVisibility)}
              options={[
                { value: 'public', label: 'Public — careers page' },
                { value: 'internal', label: 'Internal only' },
              ]}
            />
          </Field>
        </FormGrid>
        <Field label="Channels" error={errors.channels}>
          <div className="flex flex-wrap gap-x-5 gap-y-2">
            {CHANNEL_OPTIONS.map((c) => (
              <Checkbox
                key={c.value}
                label={c.label}
                checked={form.channels.includes(c.value)}
                onChange={(e) => set('channels', e.target.checked ? [...form.channels, c.value] : form.channels.filter((x) => x !== c.value))}
              />
            ))}
          </div>
        </Field>
      </div>
    </Drawer>
  );
}
