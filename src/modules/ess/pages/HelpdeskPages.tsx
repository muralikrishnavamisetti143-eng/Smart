import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useForm, Controller } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { Headset, Laptop, Lock, Plus, UserCheck, Users } from 'lucide-react';
import {
  Alert,
  Avatar,
  Badge,
  Button,
  Card,
  Checkbox,
  DataTable,
  EmptyState,
  Field,
  FileUpload,
  FilterBar,
  FormGrid,
  Input,
  PageHeader,
  SearchInput,
  Select,
  Textarea,
  type Column,
} from '@/components/ui';
import { usePermissions } from '@/auth/store';
import { apiErrorMessage } from '@/lib/http';
import { useApiMutation } from '@/lib/query';
import { cn, formatDateTime, fromNow } from '@/lib/utils';
import { helpdeskApi, keys, useMyTickets, useTicketQueue } from '../api';
import { EssStatus, HELPDESK_SUBCATEGORIES, PriorityBadge, PRIORITY_OPTIONS } from '../components/shared';
import type { Ticket } from '../types';

const PAGE_SIZE = 20;

/* ================================================================== */
/* My help-desk requests                                              */
/* ================================================================== */

export function HelpdeskPage() {
  const navigate = useNavigate();
  const { can } = usePermissions();
  const [status, setStatus] = useState('active');
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const list = useMyTickets({ status: status === 'all' ? undefined : status, q: q || undefined, page, page_size: PAGE_SIZE });

  const columns: Column<Ticket>[] = [
    { key: 'no', header: 'Ref', cell: (t) => <span className="whitespace-nowrap font-mono text-xs">{t.ticket_no}</span> },
    {
      key: 'subject',
      header: 'Subject',
      cell: (t) => (
        <div className="min-w-[200px]">
          <p className="font-medium text-ink">{t.subject}</p>
          <p className="text-xs text-ink-muted">
            {t.category} · {t.subcategory}
            {t.hr_private && ' · HR-private'}
          </p>
        </div>
      ),
    },
    { key: 'priority', header: 'Priority', cell: (t) => <PriorityBadge priority={t.priority} /> },
    { key: 'status', header: 'Status', cell: (t) => <EssStatus status={t.status} /> },
    { key: 'assignee', header: 'Handled by', cell: (t) => t.assignee?.name ?? <span className="text-ink-muted">Not yet assigned</span> },
    { key: 'updated', header: 'Updated', cell: (t) => <span className="whitespace-nowrap text-xs">{fromNow(t.updated_at)}</span> },
  ];

  return (
    <div>
      <PageHeader
        title="Help Desk"
        subtitle="Raise and track IT and HR support requests."
        actions={
          <>
            {can('helpdesk.agent') && (
              <Button variant="outline" icon={<Headset className="h-4 w-4" />} onClick={() => navigate('/helpdesk/queue')}>
                Agent queue
              </Button>
            )}
            {can('self.requests.create') && (
              <Button icon={<Plus className="h-4 w-4" />} onClick={() => navigate('/helpdesk/new')}>
                New request
              </Button>
            )}
          </>
        }
      />
      <FilterBar>
        <SearchInput
          value={q}
          onChange={(v) => {
            setQ(v);
            setPage(1);
          }}
          placeholder="Search subject or ref…"
          className="w-full sm:w-72"
        />
        <Select
          aria-label="Status"
          className="w-full sm:w-48"
          value={status}
          onChange={(e) => {
            setStatus(e.target.value);
            setPage(1);
          }}
          options={[
            { value: 'active', label: 'Open requests' },
            { value: 'awaiting_info', label: 'Awaiting my info' },
            { value: 'resolved', label: 'Resolved' },
            { value: 'closed', label: 'Closed' },
            { value: 'all', label: 'All' },
          ]}
        />
      </FilterBar>
      <DataTable
        columns={columns}
        rows={list.data?.items}
        rowKey={(t) => t.id}
        loading={list.isLoading}
        error={list.isError ? apiErrorMessage(list.error) : null}
        onRetry={() => list.refetch()}
        onRowClick={(t) => navigate(`/helpdesk/${t.id}`)}
        page={page}
        pageSize={PAGE_SIZE}
        total={list.data?.total}
        onPageChange={setPage}
        empty={
          <EmptyState
            icon={Headset}
            title={status === 'active' && !q ? 'No open requests' : 'No requests match'}
            description="Need help with a device, system access, payslip query or an HR letter? Raise a request and track it here."
            action={
              can('self.requests.create') ? (
                <Button size="sm" icon={<Plus className="h-4 w-4" />} onClick={() => navigate('/helpdesk/new')}>
                  New request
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
/* New request                                                         */
/* ================================================================== */

const schema = z.object({
  category: z.enum(['IT', 'HR']),
  subcategory: z.string().min(1, 'Choose a subcategory'),
  subject: z.string().trim().min(5, 'At least 5 characters').max(120, 'Keep it under 120 characters'),
  description: z.string().trim().min(10, 'Describe the issue in at least 10 characters').max(4000),
  priority: z.enum(['low', 'medium', 'high', 'urgent']),
  hr_private: z.boolean(),
});
type FormValues = z.infer<typeof schema>;

export function HelpdeskNewPage() {
  const navigate = useNavigate();
  const [file, setFile] = useState<File | null>(null);
  const {
    register,
    handleSubmit,
    watch,
    setValue,
    control,
    formState: { errors },
  } = useForm<FormValues>({
    resolver: zodResolver(schema),
    defaultValues: { category: 'IT', subcategory: '', subject: '', description: '', priority: 'medium', hr_private: false },
  });
  const category = watch('category');
  const subcategory = watch('subcategory');

  const create = useApiMutation((v: FormValues) => helpdeskApi.create({ ...v, attachment: file ? { name: file.name, size: file.size } : null }), {
    invalidate: [keys.tickets, keys.myRequests],
    success: (t) => `Request ${t.ticket_no} raised — the ${t.assigned_team} team has been notified`,
    onSuccess: (t) => navigate(`/helpdesk/${t.id}`, { replace: true }),
  });

  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader
        title="New help-desk request"
        breadcrumbs={
          <Link to="/helpdesk" className="hover:underline">
            Help Desk
          </Link>
        }
        subtitle="You'll get a reference number and updates as the team works on it."
      />
      <Card>
        <form onSubmit={handleSubmit((v) => create.mutate(v))} className="space-y-5" noValidate>
          <Field label="Which team do you need?" required>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2" role="radiogroup">
              {(
                [
                  { v: 'IT', icon: Laptop, title: 'IT support', desc: 'Devices, HIS/EMR, email, access, network, printers' },
                  { v: 'HR', icon: Users, title: 'HR assistance', desc: 'Payroll queries, letters, leave, policies, benefits' },
                ] as const
              ).map((o) => (
                <button
                  type="button"
                  key={o.v}
                  role="radio"
                  aria-checked={category === o.v}
                  onClick={() => {
                    setValue('category', o.v);
                    setValue('subcategory', '');
                    if (o.v === 'IT') setValue('hr_private', false);
                  }}
                  className={cn(
                    'flex items-start gap-3 rounded-xl border p-4 text-left transition',
                    category === o.v ? 'border-brand-500 bg-brand-50 ring-2 ring-brand-500/20' : 'border-slate-200 hover:border-slate-300',
                  )}
                >
                  <o.icon className={cn('mt-0.5 h-5 w-5', category === o.v ? 'text-brand-600' : 'text-ink-muted')} />
                  <span>
                    <span className="block text-sm font-medium text-ink">{o.title}</span>
                    <span className="block text-xs text-ink-muted">{o.desc}</span>
                  </span>
                </button>
              ))}
            </div>
          </Field>

          <FormGrid>
            <Field label="Subcategory" required error={errors.subcategory?.message} htmlFor="hd-sub">
              <Select
                id="hd-sub"
                {...register('subcategory', {
                  onChange: (e) => {
                    if (e.target.value === 'Personal / confidential') setValue('hr_private', true);
                  },
                })}
                placeholder="Select…"
                options={HELPDESK_SUBCATEGORIES[category].map((s) => ({ value: s, label: s }))}
                invalid={!!errors.subcategory}
              />
            </Field>
            <Field label="Priority" required error={errors.priority?.message} htmlFor="hd-pri">
              <Select id="hd-pri" {...register('priority')} options={PRIORITY_OPTIONS} />
            </Field>
          </FormGrid>

          <Field label="Subject" required error={errors.subject?.message} htmlFor="hd-subj">
            <Input id="hd-subj" {...register('subject')} placeholder="e.g. Label printer at Ward 3 nursing station not working" invalid={!!errors.subject} />
          </Field>
          <Field label="Description" required error={errors.description?.message} htmlFor="hd-desc" hint="Include location, asset tag or dates where relevant. Do not include patient identifiers.">
            <Textarea id="hd-desc" rows={5} {...register('description')} invalid={!!errors.description} />
          </Field>

          {category === 'HR' && (
            <Controller
              control={control}
              name="hr_private"
              render={({ field }) => (
                <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
                  <Checkbox
                    checked={field.value}
                    onChange={(e) => field.onChange(e.target.checked)}
                    disabled={subcategory === 'Personal / confidential'}
                    label={
                      <span className="inline-flex items-center gap-1.5 font-medium text-ink">
                        <Lock className="h-3.5 w-3.5" /> Mark as HR-private
                      </span>
                    }
                  />
                  <p className="mt-1 pl-6 text-xs text-ink-muted">Only the HR team can see HR-private requests — they are never routed to IT agents.</p>
                </div>
              )}
            />
          )}

          <Field label="Attachment (optional)" hint="Screenshot or document. Avoid images showing patient data.">
            <FileUpload value={file} onChange={setFile} />
          </Field>

          <div className="flex flex-wrap justify-end gap-2 border-t border-slate-100 pt-4">
            <Button variant="outline" onClick={() => navigate('/helpdesk')}>
              Cancel
            </Button>
            <Button type="submit" loading={create.isPending}>
              Submit request
            </Button>
          </div>
        </form>
      </Card>
    </div>
  );
}

/* ================================================================== */
/* Agent queue                                                        */
/* ================================================================== */

export function HelpdeskQueuePage() {
  const navigate = useNavigate();
  const [team, setTeam] = useState('');
  const [status, setStatus] = useState('active');
  const [assigned, setAssigned] = useState('');
  const [priority, setPriority] = useState('');
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const params = { team: team || undefined, status, assigned: assigned || undefined, priority: priority || undefined, q: q || undefined, page, page_size: PAGE_SIZE };
  const list = useTicketQueue(params);
  const teams = list.data?.teams ?? [];

  const assignMe = useApiMutation((id: string) => helpdeskApi.assign(id, { assigned_to: 'me' }), {
    invalidate: [keys.tickets],
    success: (t) => `${t.ticket_no} assigned to you`,
  });

  const reset = <T,>(fn: (v: T) => void) => (v: T) => {
    fn(v);
    setPage(1);
  };

  const columns: Column<Ticket>[] = [
    { key: 'no', header: 'Ref', cell: (t) => <span className="whitespace-nowrap font-mono text-xs">{t.ticket_no}</span> },
    {
      key: 'subject',
      header: 'Request',
      cell: (t) => (
        <div className="min-w-[220px]">
          <p className="font-medium text-ink">
            {t.hr_private && <Lock className="mr-1 inline h-3.5 w-3.5 text-red-500" aria-label="HR-private" />}
            {t.subject}
          </p>
          <p className="text-xs text-ink-muted">
            {t.requester?.name} · {t.requester?.department}
          </p>
        </div>
      ),
    },
    {
      key: 'team',
      header: 'Team',
      cell: (t) => (
        <div className="whitespace-nowrap">
          <Badge tone={t.assigned_team === 'IT' ? 'teal' : 'purple'}>{t.assigned_team}</Badge>
          <p className="mt-0.5 text-xs text-ink-muted">{t.subcategory}</p>
        </div>
      ),
    },
    { key: 'priority', header: 'Priority', cell: (t) => <PriorityBadge priority={t.priority} /> },
    { key: 'status', header: 'Status', cell: (t) => <EssStatus status={t.status} agentView /> },
    {
      key: 'due',
      header: 'SLA due',
      cell: (t) => {
        const overdue = !['resolved', 'closed'].includes(t.status) && new Date(t.due_at).getTime() < Date.now();
        return (
          <span className={cn('whitespace-nowrap text-xs', overdue && 'font-semibold text-red-600')} title={formatDateTime(t.due_at)}>
            {overdue ? `Overdue ${fromNow(t.due_at)}` : fromNow(t.due_at)}
          </span>
        );
      },
    },
    {
      key: 'assignee',
      header: 'Assignee',
      cell: (t) =>
        t.assignee ? (
          <span className="flex items-center gap-2 whitespace-nowrap">
            <Avatar name={t.assignee.name} size="sm" /> {t.assignee.name}
          </span>
        ) : (
          <Button
            size="sm"
            variant="outline"
            icon={<UserCheck className="h-3.5 w-3.5" />}
            loading={assignMe.isPending && assignMe.variables === t.id}
            onClick={(e) => {
              e.stopPropagation();
              assignMe.mutate(t.id);
            }}
          >
            Assign to me
          </Button>
        ),
    },
  ];

  return (
    <div>
      <PageHeader
        title="Help Desk Queue"
        subtitle={teams.length ? `Requests routed to your team${teams.length > 1 ? 's' : ''}: ${teams.join(' & ')}.` : 'Requests routed to your team.'}
      />
      {teams.length > 0 && !teams.includes('HR') && (
        <Alert tone="blue" className="mb-4">
          HR-private requests are never shown to IT agents.
        </Alert>
      )}
      <FilterBar>
        <SearchInput value={q} onChange={reset(setQ)} placeholder="Search ref, subject, requester…" className="w-full sm:w-72" />
        {teams.length > 1 && (
          <Select aria-label="Team" className="w-full sm:w-36" value={team} onChange={(e) => reset(setTeam)(e.target.value)} placeholder="All teams" options={teams.map((t) => ({ value: t, label: t }))} />
        )}
        <Select
          aria-label="Status"
          className="w-full sm:w-44"
          value={status}
          onChange={(e) => reset(setStatus)(e.target.value)}
          options={[
            { value: 'active', label: 'Active' },
            { value: 'open', label: 'New / unworked' },
            { value: 'in_progress', label: 'In progress' },
            { value: 'awaiting_info', label: 'Awaiting requester' },
            { value: 'resolved', label: 'Resolved' },
            { value: 'closed', label: 'Closed' },
            { value: 'all', label: 'All' },
          ]}
        />
        <Select
          aria-label="Assignment"
          className="w-full sm:w-40"
          value={assigned}
          onChange={(e) => reset(setAssigned)(e.target.value)}
          placeholder="Anyone"
          options={[
            { value: 'me', label: 'Assigned to me' },
            { value: 'unassigned', label: 'Unassigned' },
          ]}
        />
        <Select
          aria-label="Priority"
          className="w-full sm:w-36"
          value={priority}
          onChange={(e) => reset(setPriority)(e.target.value)}
          placeholder="Any priority"
          options={['urgent', 'high', 'medium', 'low'].map((p) => ({ value: p, label: p[0]!.toUpperCase() + p.slice(1) }))}
        />
      </FilterBar>
      <DataTable
        columns={columns}
        rows={list.data?.items}
        rowKey={(t) => t.id}
        loading={list.isLoading}
        error={list.isError ? apiErrorMessage(list.error) : null}
        onRetry={() => list.refetch()}
        onRowClick={(t) => navigate(`/helpdesk/${t.id}`)}
        page={page}
        pageSize={PAGE_SIZE}
        total={list.data?.total}
        onPageChange={setPage}
        empty={<EmptyState icon={Headset} title="Queue is clear" description="No requests match these filters." />}
      />
    </div>
  );
}
