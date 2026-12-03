import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { EyeOff, Lock, MessageSquareWarning, Plus, ShieldAlert, ShieldCheck, UserCheck } from 'lucide-react';
import {
  Alert,
  Badge,
  Button,
  Card,
  CardHeader,
  Checkbox,
  ConfirmDialog,
  DataTable,
  DescriptionList,
  EmptyState,
  ErrorState,
  Field,
  FilterBar,
  FormGrid,
  Input,
  Modal,
  PageHeader,
  SearchInput,
  Select,
  Textarea,
  Timeline,
  type Column,
} from '@/components/ui';
import { usePermissions } from '@/auth/store';
import { apiErrorCode, apiErrorMessage } from '@/lib/http';
import { useApiMutation } from '@/lib/query';
import { cn, formatDateTime, fromNow, titleCase } from '@/lib/utils';
import { casesApi, keys, useCase, useCaseQueue, useCaseReviewers, useMyCases } from '../api';
import { CASE_CATEGORIES, ConfidentialityBadge, DetailSkeleton, EssStatus } from '../components/shared';
import type { EmployeeCase } from '../types';

const invalidate = [keys.cases, keys.myRequests];

/* ================================================================== */
/* My cases                                                           */
/* ================================================================== */

export function FeedbackPage() {
  const navigate = useNavigate();
  const { can } = usePermissions();
  const list = useMyCases();

  const columns: Column<EmployeeCase>[] = [
    { key: 'no', header: 'Ref', cell: (k) => <span className="whitespace-nowrap font-mono text-xs">{k.case_no}</span> },
    {
      key: 'subject',
      header: 'Subject',
      cell: (k) => (
        <div className="min-w-[200px]">
          <p className="font-medium text-ink">{k.subject}</p>
          <p className="text-xs text-ink-muted">
            {titleCase(k.type)} · {k.category}
          </p>
        </div>
      ),
    },
    { key: 'conf', header: 'Confidentiality', cell: (k) => <ConfidentialityBadge level={k.confidentiality} /> },
    { key: 'status', header: 'Status', cell: (k) => <EssStatus status={k.status} /> },
    { key: 'updated', header: 'Updated', cell: (k) => <span className="whitespace-nowrap text-xs">{fromNow(k.updated_at)}</span> },
  ];

  return (
    <div>
      <PageHeader
        title="Feedback & Complaints"
        subtitle="Raise a concern, share feedback or suggest an improvement. Cases go only to authorised reviewers."
        actions={
          <>
            {can('complaints.review') && (
              <Button variant="outline" icon={<ShieldCheck className="h-4 w-4" />} onClick={() => navigate('/feedback/review')}>
                Review queue
              </Button>
            )}
            {can('self.requests.create') && (
              <Button icon={<Plus className="h-4 w-4" />} onClick={() => navigate('/feedback/new')}>
                New submission
              </Button>
            )}
          </>
        }
      />
      <DataTable
        columns={columns}
        rows={list.data?.items}
        rowKey={(k) => k.id}
        loading={list.isLoading}
        error={list.isError ? apiErrorMessage(list.error) : null}
        onRetry={() => list.refetch()}
        onRowClick={(k) => navigate(`/feedback/${k.id}`)}
        empty={
          <EmptyState
            icon={MessageSquareWarning}
            title="You haven't submitted anything yet"
            description="Your complaints, feedback and suggestions will be listed here with their status."
            action={
              can('self.requests.create') ? (
                <Button size="sm" icon={<Plus className="h-4 w-4" />} onClick={() => navigate('/feedback/new')}>
                  New submission
                </Button>
              ) : undefined
            }
          />
        }
      />
    </div>
  );
}

/* ================================================================== */
/* Submit                                                             */
/* ================================================================== */

const schema = z.object({
  type: z.enum(['complaint', 'feedback', 'suggestion']),
  category: z.string().min(1, 'Choose a category'),
  subject: z.string().trim().min(5, 'At least 5 characters').max(150),
  description: z.string().trim().min(20, 'Please give at least 20 characters of detail').max(5000),
  confidentiality: z.enum(['normal', 'confidential', 'anonymous']),
});
type FormValues = z.infer<typeof schema>;

const CONF_OPTIONS = [
  { v: 'normal', icon: ShieldCheck, title: 'Normal', desc: 'Reviewed by the HR complaints team. Your name is visible to reviewers.' },
  { v: 'confidential', icon: Lock, title: 'Confidential', desc: 'Only designated senior HR reviewers can open it. Never visible to your manager.' },
  { v: 'anonymous', icon: EyeOff, title: 'Anonymous', desc: 'Reviewers do not see your name. See the note below.' },
] as const;

export function FeedbackNewPage() {
  const navigate = useNavigate();
  const {
    register,
    handleSubmit,
    watch,
    setValue,
    formState: { errors },
  } = useForm<FormValues>({
    resolver: zodResolver(schema),
    defaultValues: { type: 'complaint', category: '', subject: '', description: '', confidentiality: 'normal' },
  });
  const conf = watch('confidentiality');
  const create = useApiMutation((v: FormValues) => casesApi.create(v), {
    invalidate,
    success: (k) => `Submitted — reference ${k.case_no}`,
    onSuccess: (k) => navigate(`/feedback/${k.id}`, { replace: true }),
  });

  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader
        title="New submission"
        breadcrumbs={
          <Link to="/feedback" className="hover:underline">
            Feedback & Complaints
          </Link>
        }
      />
      <Card>
        <form className="space-y-5" onSubmit={handleSubmit((v) => create.mutate(v))} noValidate>
          <FormGrid>
            <Field label="Type" required htmlFor="cs-type">
              <Select
                id="cs-type"
                {...register('type')}
                options={[
                  { value: 'complaint', label: 'Complaint — something went wrong' },
                  { value: 'feedback', label: 'Feedback — tell us how we are doing' },
                  { value: 'suggestion', label: 'Suggestion — an idea to improve' },
                ]}
              />
            </Field>
            <Field label="Category" required error={errors.category?.message} htmlFor="cs-cat">
              <Select id="cs-cat" {...register('category')} placeholder="Select…" options={CASE_CATEGORIES} invalid={!!errors.category} />
            </Field>
          </FormGrid>
          <Field label="Subject" required error={errors.subject?.message} htmlFor="cs-subj">
            <Input id="cs-subj" {...register('subject')} invalid={!!errors.subject} />
          </Field>
          <Field label="Details" required error={errors.description?.message} htmlFor="cs-desc" hint="Describe what happened, when and where. Do not include patient identifiers.">
            <Textarea id="cs-desc" rows={6} {...register('description')} invalid={!!errors.description} />
          </Field>

          <Field label="Confidentiality" required>
            <div className="grid grid-cols-1 gap-3 md:grid-cols-3" role="radiogroup" aria-label="Confidentiality">
              {CONF_OPTIONS.map((o) => (
                <button
                  key={o.v}
                  type="button"
                  role="radio"
                  aria-checked={conf === o.v}
                  onClick={() => setValue('confidentiality', o.v)}
                  className={cn(
                    'flex items-start gap-2.5 rounded-xl border p-3 text-left transition',
                    conf === o.v ? 'border-brand-500 bg-brand-50 ring-2 ring-brand-500/20' : 'border-slate-200 hover:border-slate-300',
                  )}
                >
                  <o.icon className={cn('mt-0.5 h-4 w-4 shrink-0', conf === o.v ? 'text-brand-600' : 'text-ink-muted')} />
                  <span>
                    <span className="block text-sm font-medium text-ink">{o.title}</span>
                    <span className="block text-xs text-ink-muted">{o.desc}</span>
                  </span>
                </button>
              ))}
            </div>
          </Field>

          {conf === 'anonymous' && (
            <Alert tone="amber" title="About anonymity — please read">
              Reviewers will not see your name, and your identity is not written to the shared audit log. However, the system keeps a protected link to your
              account so that you can follow the case and reply to questions, and authorised system administrators could access that link under the
              hospital's policy. The details you write may also identify you. If you need guaranteed anonymity, use the hospital's external whistle-blower
              channel.
            </Alert>
          )}
          {conf === 'confidential' && (
            <Alert tone="blue">Confidential cases are visible only to designated senior HR reviewers and are never shown to managers.</Alert>
          )}

          <div className="flex flex-wrap justify-end gap-2 border-t border-slate-100 pt-4">
            <Button variant="outline" onClick={() => navigate('/feedback')}>
              Cancel
            </Button>
            <Button type="submit" loading={create.isPending}>
              Submit
            </Button>
          </div>
        </form>
      </Card>
    </div>
  );
}

/* ================================================================== */
/* Case detail (submitter + reviewer views)                           */
/* ================================================================== */

export function CaseDetailPage() {
  const { id } = useParams();
  const { can } = usePermissions();
  const k = useCase(id);

  if (k.isLoading) return <DetailSkeleton />;
  if (k.isError || !k.data)
    return (
      <Card>
        {apiErrorCode(k.error) === 'not_found' ? (
          <EmptyState title="Case not available" description="It may not exist, or you may not have access to it." />
        ) : (
          <ErrorState message={apiErrorMessage(k.error)} onRetry={() => k.refetch()} />
        )}
      </Card>
    );
  return <CaseView c={k.data} reviewer={can('complaints.review') && !k.data.is_mine} />;
}

function CaseView({ c, reviewer }: { c: EmployeeCase; reviewer: boolean }) {
  const [note, setNote] = useState('');
  const [kind, setKind] = useState<'response' | 'note' | 'info_requested'>('response');
  const [closeOpen, setCloseOpen] = useState(false);
  const [actionTaken, setActionTaken] = useState(false);
  const reviewers = useCaseReviewers(reviewer);

  const act = useApiMutation((v: { action?: string; note: string; status?: string }) => casesApi.action(c.id, v), {
    invalidate,
    success: 'Update recorded',
    onSuccess: () => {
      setNote('');
      setActionTaken(false);
    },
  });
  const assign = useApiMutation((to: string) => casesApi.assign(c.id, to), { invalidate, success: 'Case assigned' });

  const closed = c.status === 'closed';
  const eligibleReviewers = (reviewers.data ?? []).filter((r) => c.confidentiality === 'normal' || r.senior);

  return (
    <div>
      <PageHeader
        breadcrumbs={
          <Link to={reviewer ? '/feedback/review' : '/feedback'} className="hover:underline">
            {reviewer ? 'Complaints Review' : 'Feedback & Complaints'}
          </Link>
        }
        title={c.subject}
        subtitle={
          <span className="flex flex-wrap items-center gap-2">
            <span className="font-mono">{c.case_no}</span>
            <EssStatus status={c.status} />
            <ConfidentialityBadge level={c.confidentiality} />
            <Badge tone="blue">{titleCase(c.type)}</Badge>
          </span>
        }
        actions={
          reviewer && !closed ? (
            <Button variant="outline" onClick={() => setCloseOpen(true)}>
              Close case
            </Button>
          ) : undefined
        }
      />

      {!reviewer && c.status === 'awaiting_info' && (
        <Alert tone="amber" title="The reviewer has asked for more information" className="mb-4">
          Reply below.
        </Alert>
      )}
      {closed && c.outcome_note && (
        <Alert tone="green" title="Outcome" className="mb-4">
          {c.outcome_note}
        </Alert>
      )}

      <div className="grid gap-6 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-2">
          <Card>
            <CardHeader title="Details" subtitle={`Submitted ${formatDateTime(c.created_at)}`} />
            <p className="whitespace-pre-wrap text-sm text-ink-soft">{c.description}</p>
          </Card>
          <Card>
            <CardHeader title="Case history" subtitle={reviewer ? 'Internal notes are never shown to the submitter.' : 'Updates the reviewers have shared with you.'} />
            <Timeline
              items={c.actions.map((a) => ({
                id: a.id,
                title: (
                  <span className="flex flex-wrap items-center gap-2">
                    {a.action === 'info_requested' ? 'Information requested' : a.action === 'response' ? 'Response' : titleCase(a.action)}
                    {a.visibility === 'internal' && (
                      <Badge tone="amber" icon={<Lock className="h-3 w-3" />}>
                        Internal
                      </Badge>
                    )}
                  </span>
                ),
                meta: `${a.actor_name} · ${formatDateTime(a.timestamp)}`,
                body: a.note ? <p className="whitespace-pre-wrap">{a.note}</p> : undefined,
                tone: a.action === 'closed' ? 'green' : a.action === 'info_requested' ? 'amber' : undefined,
              }))}
            />
            {!closed && (reviewer || c.is_mine) && (
              <form
                className="mt-6 space-y-3 border-t border-slate-100 pt-4"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (note.trim().length < 3) return;
                  if (reviewer) act.mutate({ action: actionTaken ? 'status_changed' : kind, note: note.trim(), status: actionTaken ? 'action_taken' : undefined });
                  else act.mutate({ note: note.trim() });
                }}
              >
                {reviewer && (
                  <Field label="Update type" htmlFor="case-kind">
                    <Select
                      id="case-kind"
                      value={kind}
                      onChange={(e) => setKind(e.target.value as typeof kind)}
                      options={[
                        { value: 'response', label: 'Response to submitter' },
                        { value: 'info_requested', label: 'Request more information from submitter' },
                        { value: 'note', label: 'Internal investigation note' },
                      ]}
                    />
                  </Field>
                )}
                <Field label={reviewer ? 'Message' : 'Your reply'} htmlFor="case-note">
                  <Textarea id="case-note" value={note} onChange={(e) => setNote(e.target.value)} className={kind === 'note' && reviewer ? 'bg-amber-50/50' : undefined} />
                </Field>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  {reviewer && kind === 'response' ? (
                    <Checkbox checked={actionTaken} onChange={(e) => setActionTaken(e.target.checked)} label="Mark status as “Action taken”" />
                  ) : (
                    <span />
                  )}
                  <Button type="submit" loading={act.isPending} disabled={note.trim().length < 3}>
                    {reviewer ? (kind === 'note' ? 'Add internal note' : 'Send') : 'Send reply'}
                  </Button>
                </div>
              </form>
            )}
          </Card>
        </div>

        <div className="space-y-6">
          <Card>
            <CardHeader title="Case info" />
            <DescriptionList
              cols={1}
              items={[
                {
                  label: 'Submitted by',
                  value: c.submitter ? (
                    `${c.submitter.name}${c.submitter.department ? ` · ${c.submitter.department}` : ''}`
                  ) : (
                    <span className="inline-flex items-center gap-1.5 text-ink-muted">
                      <EyeOff className="h-3.5 w-3.5" /> Anonymous
                    </span>
                  ),
                },
                { label: 'Category', value: c.category },
                { label: 'Reviewer', value: c.assignee?.name ?? 'Not yet assigned', hidden: !reviewer },
                { label: 'Last updated', value: fromNow(c.updated_at) },
                { label: 'Closed', value: formatDateTime(c.closed_at), hidden: !c.closed_at },
              ]}
            />
          </Card>
          {reviewer && !closed && (
            <Card>
              <CardHeader title="Assignment" subtitle={c.confidentiality !== 'normal' ? 'Restricted case — senior reviewers only.' : undefined} />
              <div className="flex gap-2">
                <Select
                  aria-label="Assign reviewer"
                  className="flex-1"
                  value={c.assigned_to ?? ''}
                  placeholder="Unassigned"
                  disabled={assign.isPending}
                  onChange={(e) => e.target.value && assign.mutate(e.target.value)}
                  options={eligibleReviewers.filter((r) => r.id !== c.submitter?.id).map((r) => ({ value: r.id, label: `${r.name}${r.senior ? ' (senior)' : ''}` }))}
                />
                <Button variant="outline" size="icon" aria-label="Assign to me" title="Assign to me" onClick={() => assign.mutate('me')}>
                  <UserCheck className="h-4 w-4" />
                </Button>
              </div>
            </Card>
          )}
        </div>
      </div>

      <CloseCaseDialog open={closeOpen} onClose={() => setCloseOpen(false)} caseId={c.id} />
    </div>
  );
}

function CloseCaseDialog({ open, onClose, caseId }: { open: boolean; onClose: () => void; caseId: string }) {
  const [note, setNote] = useState('');
  const [share, setShare] = useState(true);
  const close = useApiMutation((v: { outcome_note: string; share_with_submitter: boolean }) => casesApi.close(caseId, v), {
    invalidate,
    success: 'Case closed',
    onSuccess: () => {
      setNote('');
      onClose();
    },
  });
  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Close case"
      size="sm"
      footer={
        <>
          <Button variant="outline" onClick={onClose} disabled={close.isPending}>
            Cancel
          </Button>
          <Button loading={close.isPending} disabled={note.trim().length < 5} onClick={() => close.mutate({ outcome_note: note.trim(), share_with_submitter: share })}>
            Close case
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Field label="Action / outcome notes" required hint="At least 5 characters. Recorded in the audit trail.">
          <Textarea rows={4} value={note} onChange={(e) => setNote(e.target.value)} />
        </Field>
        <Checkbox checked={share} onChange={(e) => setShare(e.target.checked)} label="Share the outcome with the submitter" />
        {!share && <p className="text-xs text-ink-muted">The submitter will only see that the case was closed (per policy for sensitive outcomes).</p>}
      </div>
    </Modal>
  );
}

/* ================================================================== */
/* Reviewer queue                                                     */
/* ================================================================== */

export function ComplaintsReviewPage() {
  const navigate = useNavigate();
  const [status, setStatus] = useState('open');
  const [type, setType] = useState('');
  const [conf, setConf] = useState('');
  const [assigned, setAssigned] = useState('');
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const [claim, setClaim] = useState<EmployeeCase | null>(null);
  const list = useCaseQueue({ status, type: type || undefined, confidentiality: conf || undefined, assigned: assigned || undefined, q: q || undefined, page, page_size: 20 });
  const assign = useApiMutation((id: string) => casesApi.assign(id, 'me'), { invalidate, success: 'Case assigned to you', onSuccess: () => setClaim(null) });

  const columns: Column<EmployeeCase>[] = [
    { key: 'no', header: 'Ref', cell: (k) => <span className="whitespace-nowrap font-mono text-xs">{k.case_no}</span> },
    {
      key: 'subject',
      header: 'Case',
      cell: (k) => (
        <div className="min-w-[220px]">
          <p className="font-medium text-ink">{k.subject}</p>
          <p className="text-xs text-ink-muted">
            {titleCase(k.type)} · {k.category} · {k.submitter ? k.submitter.name : 'Anonymous'}
          </p>
        </div>
      ),
    },
    { key: 'conf', header: 'Confidentiality', cell: (k) => <ConfidentialityBadge level={k.confidentiality} /> },
    { key: 'status', header: 'Status', cell: (k) => <EssStatus status={k.status} /> },
    {
      key: 'assignee',
      header: 'Reviewer',
      cell: (k) =>
        k.assignee?.name ??
        (k.status !== 'closed' ? (
          <Button
            size="sm"
            variant="outline"
            icon={<UserCheck className="h-3.5 w-3.5" />}
            onClick={(e) => {
              e.stopPropagation();
              setClaim(k);
            }}
          >
            Take case
          </Button>
        ) : (
          '—'
        )),
    },
    { key: 'age', header: 'Updated', cell: (k) => <span className="whitespace-nowrap text-xs">{fromNow(k.updated_at)}</span> },
  ];

  return (
    <div>
      <PageHeader title="Complaints Review" subtitle="Cases routed to authorised reviewers. All actions are audited." />
      {list.data?.restricted_hidden && (
        <Alert tone="blue" className="mb-4" title="Some cases are restricted">
          <span className="inline-flex items-center gap-1">
            <ShieldAlert className="h-3.5 w-3.5" /> Confidential and anonymous cases are visible only to designated senior reviewers.
          </span>
        </Alert>
      )}
      <FilterBar>
        <SearchInput
          value={q}
          onChange={(v) => {
            setQ(v);
            setPage(1);
          }}
          placeholder="Search ref, subject, category…"
          className="w-full sm:w-72"
        />
        <Select
          aria-label="Status"
          className="w-full sm:w-40"
          value={status}
          onChange={(e) => {
            setStatus(e.target.value);
            setPage(1);
          }}
          options={[
            { value: 'open', label: 'Open cases' },
            { value: 'submitted', label: 'New' },
            { value: 'under_review', label: 'Under review' },
            { value: 'awaiting_info', label: 'Awaiting info' },
            { value: 'action_taken', label: 'Action taken' },
            { value: 'closed', label: 'Closed' },
            { value: 'all', label: 'All' },
          ]}
        />
        <Select
          aria-label="Type"
          className="w-full sm:w-36"
          value={type}
          placeholder="All types"
          onChange={(e) => setType(e.target.value)}
          options={['complaint', 'feedback', 'suggestion'].map((v) => ({ value: v, label: titleCase(v) }))}
        />
        <Select
          aria-label="Confidentiality"
          className="w-full sm:w-40"
          value={conf}
          placeholder="Any confidentiality"
          onChange={(e) => setConf(e.target.value)}
          options={['normal', 'confidential', 'anonymous'].map((v) => ({ value: v, label: titleCase(v) }))}
        />
        <Select
          aria-label="Assignment"
          className="w-full sm:w-40"
          value={assigned}
          placeholder="Anyone"
          onChange={(e) => setAssigned(e.target.value)}
          options={[
            { value: 'me', label: 'Assigned to me' },
            { value: 'unassigned', label: 'Unassigned' },
          ]}
        />
      </FilterBar>
      <DataTable
        columns={columns}
        rows={list.data?.items}
        rowKey={(k) => k.id}
        loading={list.isLoading}
        error={list.isError ? apiErrorMessage(list.error) : null}
        onRetry={() => list.refetch()}
        onRowClick={(k) => navigate(`/feedback/${k.id}`)}
        page={page}
        pageSize={20}
        total={list.data?.total}
        onPageChange={setPage}
        empty={<EmptyState icon={ShieldCheck} title="No cases match" description="New complaints and feedback routed to you will appear here." />}
      />
      <ConfirmDialog
        open={!!claim}
        onClose={() => setClaim(null)}
        onConfirm={() => claim && assign.mutate(claim.id)}
        loading={assign.isPending}
        title="Take this case?"
        message={
          <>
            <strong>{claim?.case_no}</strong> will be assigned to you and its status set to “Under review”.
          </>
        }
        confirmLabel="Assign to me"
      />
    </div>
  );
}
