import { useEffect, useState } from 'react';
import { Link, Navigate, useNavigate, useParams } from 'react-router-dom';
import { CheckCircle2, ClipboardList, FileCheck2, ListPlus, Plus, ShieldOff, Undo2, UserMinus } from 'lucide-react';
import {
  Alert,
  Avatar,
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
  ProgressBar,
  SearchInput,
  Select,
  Skeleton,
  Stepper,
  Textarea,
  Timeline,
  type Column,
} from '@/components/ui';
import { usePermissions } from '@/auth/store';
import { employeeOptions, useEmployeeOptions } from '@/api/lookups';
import { apiErrorCode, apiErrorMessage } from '@/lib/http';
import { useApiMutation } from '@/lib/query';
import { cn, dayjs, formatDate, formatDateTime, fromNow, titleCase } from '@/lib/utils';
import { keys, separationApi, useClearanceTasks, useSeparation, useSeparations } from '../api';
import { DetailSkeleton, EssStatus, REASON_CATEGORIES, reasonLabel } from '../components/shared';
import { SEPARATION_STEPS, stepIndex } from './ResignationPage';
import type { ClearanceTask, ExitInterview, Separation } from '../types';

const invalidate = [keys.separations, keys.clearance, keys.myRequests, keys.approvals];

/* ================================================================== */
/* HR list                                                            */
/* ================================================================== */

export function SeparationsPage() {
  const navigate = useNavigate();
  const [status, setStatus] = useState('active');
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const [initiate, setInitiate] = useState(false);
  const list = useSeparations({ status, q: q || undefined, page, page_size: 20 });

  const columns: Column<Separation>[] = [
    {
      key: 'emp',
      header: 'Employee',
      cell: (s) => (
        <div className="flex min-w-[190px] items-center gap-2.5">
          <Avatar name={s.employee?.name} size="sm" />
          <div className="min-w-0">
            <p className="truncate font-medium text-ink">{s.employee?.name}</p>
            <p className="truncate text-xs text-ink-muted">
              {s.employee?.employee_code} · {s.employee?.department}
            </p>
          </div>
        </div>
      ),
    },
    {
      key: 'ref',
      header: 'Request',
      cell: (s) => (
        <div className="whitespace-nowrap">
          <p className="font-mono text-xs">{s.sep_no}</p>
          <p className="text-xs text-ink-muted">
            {titleCase(s.separation_type)} · {reasonLabel(s.reason_category)}
          </p>
        </div>
      ),
    },
    {
      key: 'lwd',
      header: 'Last working day',
      cell: (s) => (
        <div className="whitespace-nowrap text-xs">
          <p className="font-medium text-ink">{formatDate(s.confirmed_lwd ?? s.proposed_lwd)}</p>
          <p className="text-ink-muted">{s.confirmed_lwd ? 'Confirmed' : `Proposed${s.early_release_requested ? ' · early release' : ''}`}</p>
        </div>
      ),
    },
    { key: 'status', header: 'Status', cell: (s) => <EssStatus status={s.status} /> },
    {
      key: 'clr',
      header: 'Clearance',
      cell: (s) =>
        s.clearance && s.clearance.total ? (
          <div className="w-28">
            <p className="mb-1 text-xs">
              {s.clearance.done}/{s.clearance.total}
            </p>
            <ProgressBar value={s.clearance.done} max={s.clearance.total} tone={s.clearance.done === s.clearance.total ? 'green' : 'blue'} label="Clearance" />
          </div>
        ) : (
          <span className="text-xs text-ink-muted">—</span>
        ),
    },
    { key: 'upd', header: 'Updated', cell: (s) => <span className="whitespace-nowrap text-xs">{fromNow(s.updated_at)}</span> },
  ];

  return (
    <div>
      <PageHeader
        title="Separations"
        subtitle="Resignations and exits: confirm last working day, route clearance, record exit interviews and complete separation."
        actions={
          <Button icon={<UserMinus className="h-4 w-4" />} onClick={() => setInitiate(true)}>
            Initiate separation
          </Button>
        }
      />
      <FilterBar>
        <SearchInput
          value={q}
          onChange={(v) => {
            setQ(v);
            setPage(1);
          }}
          placeholder="Search name, code or ref…"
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
            { value: 'active', label: 'In progress' },
            { value: 'pending_manager', label: 'Awaiting manager' },
            { value: 'pending_hr', label: 'Awaiting HR' },
            { value: 'approved', label: 'In clearance' },
            { value: 'completed', label: 'Completed' },
            { value: 'withdrawn', label: 'Withdrawn' },
            { value: 'all', label: 'All' },
          ]}
        />
      </FilterBar>
      <DataTable
        columns={columns}
        rows={list.data?.items}
        rowKey={(s) => s.id}
        loading={list.isLoading}
        error={list.isError ? apiErrorMessage(list.error) : null}
        onRetry={() => list.refetch()}
        onRowClick={(s) => navigate(`/separations/${s.id}`)}
        page={page}
        pageSize={20}
        total={list.data?.total}
        onPageChange={setPage}
        empty={<EmptyState icon={UserMinus} title="No separations here" description="Resignations submitted by employees appear here after their manager responds." />}
      />
      <InitiateModal open={initiate} onClose={() => setInitiate(false)} onCreated={(id) => navigate(`/separations/${id}`)} />
    </div>
  );
}

function InitiateModal({ open, onClose, onCreated }: { open: boolean; onClose: () => void; onCreated: (id: string) => void }) {
  const [empQ, setEmpQ] = useState('');
  const emps = useEmployeeOptions({ q: empQ || undefined, status: 'active' });
  const [form, setForm] = useState({ employee_id: '', separation_type: 'resignation', reason_category: '', reason: '', proposed_lwd: '', early_release_requested: false });
  const set = (k: keyof typeof form, v: string | boolean) => setForm((f) => ({ ...f, [k]: v }));
  const create = useApiMutation(() => separationApi.create(form), {
    invalidate,
    success: (s) => `${s.sep_no} created and routed for approval`,
    onSuccess: (s) => {
      onClose();
      onCreated(s.id);
    },
  });
  const valid = form.employee_id && form.reason_category && form.reason.trim().length >= 10 && form.proposed_lwd;
  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Initiate separation"
      description="For resignations received offline, retirement or contract end. Routed to the manager, then HR."
      size="lg"
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button disabled={!valid} loading={create.isPending} onClick={() => create.mutate(undefined)}>
            Create
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <FormGrid>
          <Field label="Find employee">
            <SearchInput value={empQ} onChange={setEmpQ} placeholder="Name or code…" />
          </Field>
          <Field label="Employee" required>
            <Select value={form.employee_id} onChange={(e) => set('employee_id', e.target.value)} placeholder={emps.isLoading ? 'Loading…' : 'Select…'} options={employeeOptions(emps.data)} />
          </Field>
          <Field label="Type" required>
            <Select
              value={form.separation_type}
              onChange={(e) => set('separation_type', e.target.value)}
              options={['resignation', 'retirement', 'contract_end', 'termination'].map((v) => ({ value: v, label: titleCase(v) }))}
            />
          </Field>
          <Field label="Reason category" required>
            <Select value={form.reason_category} onChange={(e) => set('reason_category', e.target.value)} placeholder="Select…" options={REASON_CATEGORIES} />
          </Field>
          <Field label="Proposed last working day" required>
            <Input type="date" min={dayjs().format('YYYY-MM-DD')} value={form.proposed_lwd} onChange={(e) => set('proposed_lwd', e.target.value)} />
          </Field>
          <Field label=" ">
            <Checkbox checked={form.early_release_requested} onChange={(e) => set('early_release_requested', e.target.checked)} label="Before notice period end (early release)" />
          </Field>
        </FormGrid>
        <Field label="Reason / notes" required hint="At least 10 characters.">
          <Textarea value={form.reason} onChange={(e) => set('reason', e.target.value)} />
        </Field>
      </div>
    </Modal>
  );
}

/* ================================================================== */
/* Detail                                                             */
/* ================================================================== */

export function SeparationDetailPage() {
  const { id } = useParams();
  const { can, user } = usePermissions();
  const q = useSeparation(id);

  if (q.isLoading) return <DetailSkeleton />;
  if (q.isError || !q.data)
    return (
      <Card>
        {apiErrorCode(q.error) === 'not_found' ? (
          <EmptyState icon={ShieldOff} title="Separation not available" description="It may not exist, or it is outside your access." />
        ) : (
          <ErrorState message={apiErrorMessage(q.error)} onRetry={() => q.refetch()} />
        )}
      </Card>
    );
  const s = q.data;
  if (s.employee_id === user?.employee_id) return <Navigate to="/me/resignation" replace />;
  const hr = can('separation.manage');
  return <SeparationView s={s} hr={hr} />;
}

function SeparationView({ s, hr }: { s: Separation; hr: boolean }) {
  const [withdrawOpen, setWithdrawOpen] = useState(false);
  const withdraw = useApiMutation((reason: string) => separationApi.withdraw(s.id, reason), { invalidate, success: 'Separation withdrawn', onSuccess: () => setWithdrawOpen(false) });
  const open = s.status !== 'completed' && s.status !== 'withdrawn';

  return (
    <div>
      <PageHeader
        breadcrumbs={
          hr ? (
            <Link to="/separations" className="hover:underline">
              Separations
            </Link>
          ) : (
            <Link to="/approvals" className="hover:underline">
              Approvals
            </Link>
          )
        }
        title={
          <span className="flex items-center gap-3">
            <Avatar name={s.employee?.name} />
            {s.employee?.name}
          </span>
        }
        subtitle={
          <span className="flex flex-wrap items-center gap-2">
            <span className="font-mono">{s.sep_no}</span> · {s.employee?.designation} · {s.employee?.department}
            <EssStatus status={s.status} />
          </span>
        }
        actions={
          hr && open && s.status !== 'approved' ? (
            <Button variant="outline" icon={<Undo2 className="h-4 w-4" />} onClick={() => setWithdrawOpen(true)}>
              Withdraw
            </Button>
          ) : hr && s.status === 'approved' ? (
            <Button variant="ghost" icon={<Undo2 className="h-4 w-4" />} onClick={() => setWithdrawOpen(true)}>
              Withdraw (retain employee)
            </Button>
          ) : undefined
        }
      />

      <Card className="mb-6">
        <div className="overflow-x-auto pb-1">
          <Stepper steps={SEPARATION_STEPS} current={stepIndex(s)} />
        </div>
      </Card>

      {!hr && s.status === 'pending_manager' && (
        <Alert tone="blue" className="mb-6">
          Your confirmation is handled in <Link to="/approvals" className="font-medium underline">Approvals</Link>. HR confirms the final last working day afterwards.
        </Alert>
      )}

      <div className="grid gap-6 xl:grid-cols-3">
        <div className="space-y-6 xl:col-span-2">
          <Card>
            <CardHeader title="Request" subtitle={`Initiated by ${s.initiated_by_name} on ${formatDateTime(s.submitted_at)}`} />
            <DescriptionList
              items={[
                { label: 'Type', value: titleCase(s.separation_type) },
                { label: 'Reason category', value: reasonLabel(s.reason_category) },
                { label: 'Notice period', value: `${s.notice_period_days} days (ends ${formatDate(s.earliest_lwd)})` },
                { label: 'Proposed LWD', value: <>{formatDate(s.proposed_lwd)}{s.early_release_requested && <Badge tone="amber" className="ml-2">Early release requested</Badge>}</> },
                { label: 'Confirmed LWD', value: s.confirmed_lwd ? formatDate(s.confirmed_lwd) : 'Not yet confirmed' },
                { label: 'Access revocation', value: s.access_revocation_at ? formatDateTime(s.access_revocation_at) : '—' },
                { label: 'Manager', value: s.manager_recommendation ? `${s.manager_recommendation === 'supported' ? 'Supported' : 'Did not support'}${s.manager_comment ? ` — “${s.manager_comment}”` : ''}` : 'Awaiting response' },
                { label: 'F&F settlement', value: titleCase(s.fnf_status ?? 'not_started') },
                { label: 'Reason', value: <span className="whitespace-pre-wrap">{s.reason}</span> },
                { label: 'HR comment', value: s.hr_comment, hidden: !s.hr_comment },
              ]}
            />
          </Card>

          {hr && (s.status === 'pending_hr' || s.status === 'pending_manager') && <HrDecision s={s} />}
          {(s.status === 'approved' || s.status === 'completed') && <Clearance s={s} hr={hr} />}
          {hr && (s.status === 'approved' || s.status === 'completed') && <ExitRecordCard s={s} />}
        </div>

        <div className="space-y-6">
          {hr && s.status === 'approved' && <CompleteCard s={s} />}
          {s.status === 'completed' && (
            <Alert tone="green" title="Separation completed">
              Separation date {formatDate(s.exit_record.separation_date)}. Access revocation is scheduled and full & final settlement was initiated with Payroll. Employee history is retained.
            </Alert>
          )}
          <Card>
            <CardHeader title="Timeline" />
            <Timeline items={[...s.events].reverse().map((e) => ({ id: e.id, title: e.title, meta: `${e.actor_name} · ${formatDateTime(e.timestamp)}`, body: e.note }))} />
          </Card>
        </div>
      </div>

      <ConfirmDialog
        open={withdrawOpen}
        onClose={() => setWithdrawOpen(false)}
        onConfirm={(r) => withdraw.mutate(r ?? '')}
        loading={withdraw.isPending}
        tone="danger"
        requireReason
        title="Withdraw this separation?"
        message="Open approvals are cancelled and outstanding clearance tasks are waived. The employee is notified."
        confirmLabel="Withdraw"
      />
    </div>
  );
}

function HrDecision({ s }: { s: Separation }) {
  const [lwd, setLwd] = useState(s.proposed_lwd);
  const [time, setTime] = useState('18:00');
  const [comment, setComment] = useState('');
  const [confirm, setConfirm] = useState(false);
  const approve = useApiMutation(
    () => separationApi.approve(s.id, { confirmed_lwd: lwd, comment: comment.trim() || undefined, access_revocation_at: dayjs(`${lwd}T${time}`).toISOString() }),
    { invalidate, success: 'Separation approved — employee notified', onSuccess: () => setConfirm(false) },
  );
  const beforeNotice = dayjs(lwd).isBefore(dayjs(s.earliest_lwd));
  return (
    <Card>
      <CardHeader title="HR decision" subtitle="Confirm the final last working day and when system access should end." />
      {s.status === 'pending_manager' && (
        <Alert tone="amber" className="mb-4">
          The manager has not responded yet. Approving now overrides the pending manager confirmation (recorded in the timeline).
        </Alert>
      )}
      <FormGrid cols={3}>
        <Field label="Confirmed last working day" required>
          <Input type="date" min={dayjs().format('YYYY-MM-DD')} value={lwd} onChange={(e) => setLwd(e.target.value)} />
        </Field>
        <Field label="Access revocation time" hint="On the confirmed LWD (org timezone)">
          <Input type="time" value={time} onChange={(e) => setTime(e.target.value)} />
        </Field>
        <div className="flex items-end">{beforeNotice && <Badge tone="amber">{dayjs(s.earliest_lwd).diff(dayjs(lwd), 'day')} days short of notice</Badge>}</div>
      </FormGrid>
      <Field label="Comment (shared with the employee)" className="mt-4">
        <Textarea value={comment} onChange={(e) => setComment(e.target.value)} />
      </Field>
      <div className="mt-4 flex justify-end">
        <Button variant="success" icon={<CheckCircle2 className="h-4 w-4" />} disabled={!lwd} onClick={() => setConfirm(true)}>
          Approve separation
        </Button>
      </div>
      <ConfirmDialog
        open={confirm}
        onClose={() => setConfirm(false)}
        onConfirm={() => approve.mutate(undefined)}
        loading={approve.isPending}
        tone="success"
        title="Approve separation?"
        message={
          <>
            Last working day <strong>{formatDate(lwd)}</strong>; access ends {time} that day.{beforeNotice ? ' This is before the notice period ends (early release).' : ''} Next, create clearance tasks.
          </>
        }
        confirmLabel="Approve"
      />
    </Card>
  );
}

const DEPT_TONE: Record<string, 'teal' | 'amber' | 'purple' | 'blue' | 'gray'> = { IT: 'teal', Finance: 'amber', Admin: 'purple', Department: 'blue', HR: 'gray' };

function Clearance({ s, hr }: { s: Separation; hr: boolean }) {
  const { user } = usePermissions();
  const tasks = useClearanceTasks(s.id);
  const [addOpen, setAddOpen] = useState(false);
  const [waive, setWaive] = useState<ClearanceTask | null>(null);
  const editable = s.status === 'approved';
  const template = useApiMutation(() => separationApi.createTasks(s.id, { template: true }), { invalidate, success: (r) => `${r.length} clearance tasks routed to owners` });
  const update = useApiMutation((v: { id: string; status: string; remarks?: string }) => separationApi.updateTask(v.id, { status: v.status, remarks: v.remarks }), {
    invalidate,
    success: 'Clearance task updated',
    onSuccess: () => setWaive(null),
  });

  const columns: Column<ClearanceTask>[] = [
    { key: 'dept', header: 'Department', cell: (t) => <Badge tone={DEPT_TONE[t.department] ?? 'gray'}>{t.department}</Badge> },
    {
      key: 'title',
      header: 'Task',
      cell: (t) => (
        <div className="min-w-[200px]">
          <p className="text-ink">{t.title}</p>
          {t.remarks && <p className="text-xs text-ink-muted">{t.remarks}</p>}
        </div>
      ),
    },
    { key: 'owner', header: 'Owner', cell: (t) => <span className="whitespace-nowrap">{t.owner?.name ?? '—'}</span> },
    {
      key: 'due',
      header: 'Due',
      cell: (t) => {
        const overdue = !['completed', 'waived'].includes(t.status) && dayjs(t.due_date).isBefore(dayjs().startOf('day'));
        return <span className={cn('whitespace-nowrap text-xs', overdue && 'font-semibold text-red-600')}>{formatDate(t.due_date)}{overdue && ' · overdue'}</span>;
      },
    },
    { key: 'status', header: 'Status', cell: (t) => <EssStatus status={t.status} /> },
    {
      key: 'act',
      header: <span className="sr-only">Actions</span>,
      align: 'right',
      cell: (t) =>
        editable && (hr || t.owner_id === user?.employee_id) && !['completed', 'waived'].includes(t.status) ? (
          <div className="flex justify-end gap-1">
            {t.status === 'pending' && (
              <Button size="sm" variant="ghost" onClick={() => update.mutate({ id: t.id, status: 'in_progress' })}>
                Start
              </Button>
            )}
            <Button size="sm" variant="outline" onClick={() => update.mutate({ id: t.id, status: 'completed' })}>
              Mark done
            </Button>
            {hr && (
              <Button size="sm" variant="ghost" onClick={() => setWaive(t)}>
                Waive
              </Button>
            )}
          </div>
        ) : null,
    },
  ];

  return (
    <Card padded={false}>
      <div className="p-5 pb-0">
        <CardHeader
          title="Clearance"
          subtitle="Routed to IT, Finance, Admin and the department with owners and due dates."
          actions={
            hr && editable && tasks.data && tasks.data.length > 0 ? (
              <Button size="sm" variant="outline" icon={<Plus className="h-4 w-4" />} onClick={() => setAddOpen(true)}>
                Add task
              </Button>
            ) : undefined
          }
        />
      </div>
      {tasks.isLoading ? (
        <div className="space-y-2 p-5">
          <Skeleton className="h-8 w-full" />
          <Skeleton className="h-8 w-full" />
        </div>
      ) : tasks.isError ? (
        <ErrorState message={apiErrorMessage(tasks.error)} onRetry={() => tasks.refetch()} />
      ) : tasks.data && tasks.data.length === 0 ? (
        <EmptyState
          icon={ClipboardList}
          title="No clearance tasks yet"
          description="Generate the standard checklist (IT, Finance, Admin, Department, HR) or add tasks one by one."
          action={
            hr && editable ? (
              <div className="flex flex-wrap justify-center gap-2">
                <Button icon={<ListPlus className="h-4 w-4" />} loading={template.isPending} onClick={() => template.mutate(undefined)}>
                  Generate standard checklist
                </Button>
                <Button variant="outline" onClick={() => setAddOpen(true)}>
                  Add a task
                </Button>
              </div>
            ) : undefined
          }
        />
      ) : (
        <div className="px-5 pb-5">
          <DataTable columns={columns} rows={tasks.data} rowKey={(t) => t.id} dense />
        </div>
      )}
      <AddTaskModal open={addOpen} onClose={() => setAddOpen(false)} s={s} />
      <ConfirmDialog
        open={!!waive}
        onClose={() => setWaive(null)}
        onConfirm={(r) => waive && update.mutate({ id: waive.id, status: 'waived', remarks: r })}
        loading={update.isPending}
        requireReason
        reasonLabel="Reason for waiving"
        title={`Waive ${waive?.department} clearance?`}
        message={waive?.title}
        confirmLabel="Waive"
      />
    </Card>
  );
}

function AddTaskModal({ open, onClose, s }: { open: boolean; onClose: () => void; s: Separation }) {
  const emps = useEmployeeOptions({ status: 'active' });
  const [form, setForm] = useState({ department: 'IT', title: '', owner_id: '', due_date: s.confirmed_lwd ?? '' });
  useEffect(() => {
    if (open) setForm({ department: 'IT', title: '', owner_id: '', due_date: s.confirmed_lwd ?? '' });
  }, [open, s.confirmed_lwd]);
  const add = useApiMutation(() => separationApi.createTasks(s.id, form), { invalidate, success: 'Task added and owner notified', onSuccess: onClose });
  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Add clearance task"
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button disabled={form.title.trim().length < 3 || !form.owner_id || !form.due_date} loading={add.isPending} onClick={() => add.mutate(undefined)}>
            Add task
          </Button>
        </>
      }
    >
      <FormGrid>
        <Field label="Department" required>
          <Select value={form.department} onChange={(e) => setForm({ ...form, department: e.target.value })} options={['IT', 'Finance', 'Admin', 'Department', 'HR'].map((d) => ({ value: d, label: d }))} />
        </Field>
        <Field label="Due date" required>
          <Input type="date" value={form.due_date} onChange={(e) => setForm({ ...form, due_date: e.target.value })} />
        </Field>
        <Field label="Task" required className="sm:col-span-2">
          <Input value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} placeholder="e.g. Return pager and OT access card" />
        </Field>
        <Field label="Owner" required className="sm:col-span-2">
          <Select value={form.owner_id} onChange={(e) => setForm({ ...form, owner_id: e.target.value })} placeholder={emps.isLoading ? 'Loading…' : 'Select owner…'} options={employeeOptions(emps.data)} />
        </Field>
      </FormGrid>
    </Modal>
  );
}

function ExitRecordCard({ s }: { s: Separation }) {
  const ei = s.exit_record.exit_interview;
  const editable = s.status === 'approved';
  const [handover, setHandover] = useState(s.exit_record.handover_status);
  const [docs, setDocs] = useState(s.exit_record.document_refs.join(', '));
  const [withInterview, setWithInterview] = useState(!!ei);
  const [form, setForm] = useState<ExitInterview>(
    ei ?? { conducted_on: dayjs().format('YYYY-MM-DD'), primary_reason: s.reason_category, would_rejoin: 'maybe', rating: 3, comments: '' },
  );
  const save = useApiMutation(
    () =>
      separationApi.exitRecord(s.id, {
        handover_status: handover,
        document_refs: docs
          .split(',')
          .map((d) => d.trim())
          .filter(Boolean),
        exit_interview: withInterview ? form : undefined,
      }),
    { invalidate, success: 'Exit record saved' },
  );

  return (
    <Card>
      <CardHeader title="Exit record" subtitle="Handover status, exit interview and documents." />
      <div className="space-y-4">
        <FormGrid>
          <Field label="Handover status">
            <Select
              value={handover}
              disabled={!editable}
              onChange={(e) => setHandover(e.target.value as typeof handover)}
              options={[
                { value: 'not_started', label: 'Not started' },
                { value: 'in_progress', label: 'In progress' },
                { value: 'completed', label: 'Completed' },
              ]}
            />
          </Field>
          <Field label="Document references" hint="Comma-separated (e.g. resignation letter, relieving letter)">
            <Input value={docs} disabled={!editable} onChange={(e) => setDocs(e.target.value)} />
          </Field>
        </FormGrid>

        <div className="rounded-lg border border-slate-200 p-4">
          {ei && !editable ? null : (
            <Checkbox checked={withInterview} disabled={!editable} onChange={(e) => setWithInterview(e.target.checked)} label={<span className="font-medium text-ink">{ei ? 'Exit interview recorded' : 'Record exit interview'}</span>} />
          )}
          {withInterview && (
            <div className="mt-4 space-y-4">
              <FormGrid cols={4}>
                <Field label="Conducted on" required>
                  <Input type="date" disabled={!editable} value={form.conducted_on} onChange={(e) => setForm({ ...form, conducted_on: e.target.value })} />
                </Field>
                <Field label="Primary reason" required>
                  <Select disabled={!editable} value={form.primary_reason} onChange={(e) => setForm({ ...form, primary_reason: e.target.value })} options={REASON_CATEGORIES} />
                </Field>
                <Field label="Would rejoin?">
                  <Select
                    disabled={!editable}
                    value={form.would_rejoin}
                    onChange={(e) => setForm({ ...form, would_rejoin: e.target.value as ExitInterview['would_rejoin'] })}
                    options={[
                      { value: 'yes', label: 'Yes' },
                      { value: 'maybe', label: 'Maybe' },
                      { value: 'no', label: 'No' },
                    ]}
                  />
                </Field>
                <Field label="Overall experience (1–5)">
                  <Select disabled={!editable} value={String(form.rating)} onChange={(e) => setForm({ ...form, rating: Number(e.target.value) })} options={[1, 2, 3, 4, 5].map((n) => ({ value: String(n), label: `${n}` }))} />
                </Field>
              </FormGrid>
              <Field label="Interview notes" hint="Confidential to HR.">
                <Textarea disabled={!editable} value={form.comments ?? ''} onChange={(e) => setForm({ ...form, comments: e.target.value })} />
              </Field>
              {ei?.interviewer_name && <p className="text-xs text-ink-muted">Interviewer: {ei.interviewer_name}</p>}
            </div>
          )}
        </div>
        {editable && (
          <div className="flex justify-end">
            <Button icon={<FileCheck2 className="h-4 w-4" />} loading={save.isPending} onClick={() => save.mutate(undefined)}>
              Save exit record
            </Button>
          </div>
        )}
      </div>
    </Card>
  );
}

function CompleteCard({ s }: { s: Separation }) {
  const [confirm, setConfirm] = useState(false);
  const complete = useApiMutation(() => separationApi.complete(s.id), { invalidate, success: 'Separation completed', onSuccess: () => setConfirm(false) });
  const clr = s.clearance ?? { total: 0, done: 0 };
  const checks = [
    { ok: clr.total > 0 && clr.done === clr.total, label: `Clearance tasks complete (${clr.done}/${clr.total})` },
    { ok: s.exit_record.handover_status === 'completed', label: 'Handover marked completed' },
    { ok: !!s.exit_record.exit_interview, label: 'Exit interview recorded (recommended)', optional: true },
  ];
  const ready = checks.every((c) => c.ok || c.optional);
  return (
    <Card>
      <CardHeader title="Complete separation" />
      <ul className="space-y-2 text-sm">
        {checks.map((c) => (
          <li key={c.label} className="flex items-start gap-2">
            <CheckCircle2 className={cn('mt-0.5 h-4 w-4 shrink-0', c.ok ? 'text-emerald-500' : 'text-slate-300')} aria-hidden />
            <span className={c.ok ? 'text-ink' : 'text-ink-muted'}>
              {c.label}
              <span className="sr-only">{c.ok ? ' — done' : ' — pending'}</span>
            </span>
          </li>
        ))}
      </ul>
      <Button className="mt-4 w-full justify-center" variant="danger" disabled={!ready} onClick={() => setConfirm(true)}>
        Complete separation
      </Button>
      {!ready && <p className="mt-2 text-xs text-ink-muted">Finish the required items above first.</p>}
      <ConfirmDialog
        open={confirm}
        onClose={() => setConfirm(false)}
        onConfirm={() => complete.mutate(undefined)}
        loading={complete.isPending}
        tone="danger"
        title="Complete this separation?"
        message={
          <ul className="list-disc space-y-1 pl-5">
            <li>Separation date is recorded as {formatDate(s.confirmed_lwd)}.</li>
            <li>Application access revocation is triggered for {s.access_revocation_at ? formatDateTime(s.access_revocation_at) : 'the end of the LWD'}.</li>
            <li>Full & final settlement is initiated with Payroll.</li>
            <li>Employee history is retained — nothing is deleted.</li>
          </ul>
        }
        confirmLabel="Complete separation"
      />
    </Card>
  );
}
