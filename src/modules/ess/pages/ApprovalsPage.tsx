import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { CheckCheck, CheckCircle2, ExternalLink, Inbox, XCircle } from 'lucide-react';
import {
  Alert,
  Avatar,
  Badge,
  Button,
  Card,
  ConfirmDialog,
  DataTable,
  DescriptionList,
  Drawer,
  EmptyState,
  ErrorState,
  Field,
  FilterBar,
  PageHeader,
  SearchInput,
  Select,
  Skeleton,
  StatusBadge,
  Tabs,
  Textarea,
  type Column,
} from '@/components/ui';
import { usePermissions } from '@/auth/store';
import { apiErrorCode, apiErrorMessage } from '@/lib/http';
import { formatDate, formatDateTime, fromNow, titleCase } from '@/lib/utils';
import { approvalsApi, keys, useApproval, useApprovals, useRequestedApprovals } from '../api';
import { moduleLabel } from '../components/shared';
import type { ApprovalItem } from '../types';

type TabKey = 'pending' | 'decided' | 'submitted';

function handleDecisionError(err: unknown) {
  const code = apiErrorCode(err);
  if (code === 'ALREADY_DECIDED') toast.warning('Already actioned — this request was approved or rejected by someone else. Showing the current state.');
  else if (code === 'SELF_APPROVAL_FORBIDDEN') toast.error('You cannot approve or reject your own request.');
  else toast.error(apiErrorMessage(err));
}

export default function ApprovalsPage() {
  const { user, can } = usePermissions();
  const [tab, setTab] = useState<TabKey>('pending');
  const [moduleFilter, setModuleFilter] = useState('');
  const [q, setQ] = useState('');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [openId, setOpenId] = useState<string | null>(null);
  const [bulkOpen, setBulkOpen] = useState(false);
  const qc = useQueryClient();

  const pending = useApprovals('pending');
  const all = useApprovals('all');
  const requested = useRequestedApprovals(tab === 'submitted');

  const source: ApprovalItem[] | undefined =
    tab === 'pending' ? pending.data?.items : tab === 'decided' ? all.data?.items.filter((a) => a.status !== 'pending') : requested.data?.items;
  const active = tab === 'pending' ? pending : tab === 'decided' ? all : requested;

  const moduleOptions = useMemo(() => {
    const set = new Set((source ?? []).map((a) => a.module));
    return Array.from(set)
      .sort()
      .map((m) => ({ value: m, label: moduleLabel(m) }));
  }, [source]);

  const rows = useMemo(
    () =>
      (source ?? [])
        .filter((a) => !moduleFilter || a.module === moduleFilter)
        .filter((a) => {
          if (!q) return true;
          const n = q.toLowerCase();
          return [a.title, a.summary, a.requester?.name, a.requester?.employee_code].some((f) => f?.toLowerCase().includes(n));
        })
        .sort((a, b) => (tab === 'pending' ? a.created_at.localeCompare(b.created_at) : (b.decided_at ?? b.created_at).localeCompare(a.decided_at ?? a.created_at))),
    [source, moduleFilter, q, tab],
  );

  const selectable = (a: ApprovalItem) => tab === 'pending' && a.status === 'pending' && a.requester_id !== user?.employee_id && can('approvals.decide');
  const selectableRows = rows.filter(selectable);
  const allChecked = selectableRows.length > 0 && selectableRows.every((r) => selected.has(r.id));

  const toggle = (id: string) =>
    setSelected((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });

  const bulk = useMutation({
    mutationFn: async (ids: string[]) => {
      let ok = 0;
      let already = 0;
      const failed: string[] = [];
      for (const id of ids) {
        try {
          await approvalsApi.approve(id);
          ok++;
        } catch (e) {
          if (apiErrorCode(e) === 'ALREADY_DECIDED') already++;
          else failed.push(apiErrorMessage(e));
        }
      }
      return { ok, already, failed };
    },
    onSuccess: ({ ok, already, failed }) => {
      if (ok) toast.success(`${ok} request${ok === 1 ? '' : 's'} approved`);
      if (already) toast.warning(`${already} request${already === 1 ? ' was' : 's were'} already actioned by someone else`);
      if (failed.length) toast.error(`${failed.length} could not be approved: ${failed[0]}`);
      setSelected(new Set());
      setBulkOpen(false);
      qc.invalidateQueries({ queryKey: keys.approvals });
      qc.invalidateQueries({ queryKey: keys.notifications });
    },
  });

  const columns: Column<ApprovalItem>[] = [
    ...(tab === 'pending' && can('approvals.decide')
      ? [
          {
            key: 'sel',
            header: (
              <input
                type="checkbox"
                aria-label="Select all"
                className="h-4 w-4 rounded border-slate-300"
                checked={allChecked}
                disabled={!selectableRows.length}
                onChange={() => setSelected(allChecked ? new Set() : new Set(selectableRows.map((r) => r.id)))}
              />
            ),
            className: 'w-10',
            cell: (a: ApprovalItem) => (
              <input
                type="checkbox"
                aria-label={`Select ${a.title}`}
                className="h-4 w-4 rounded border-slate-300"
                checked={selected.has(a.id)}
                disabled={!selectable(a)}
                title={!selectable(a) ? 'You cannot approve your own request' : undefined}
                onClick={(e) => e.stopPropagation()}
                onChange={() => toggle(a.id)}
              />
            ),
          } satisfies Column<ApprovalItem>,
        ]
      : []),
    ...(tab !== 'submitted'
      ? [
          {
            key: 'requester',
            header: 'Requester',
            cell: (a: ApprovalItem) => (
              <div className="flex min-w-[180px] items-center gap-2.5">
                <Avatar name={a.requester?.name} src={a.requester?.photo_url} size="sm" />
                <div className="min-w-0">
                  <p className="truncate font-medium text-ink">{a.requester?.name ?? '—'}</p>
                  <p className="truncate text-xs text-ink-muted">{[a.requester?.designation, a.requester?.department].filter(Boolean).join(' · ')}</p>
                </div>
              </div>
            ),
          } satisfies Column<ApprovalItem>,
        ]
      : []),
    {
      key: 'title',
      header: 'Request',
      cell: (a) => (
        <div className="min-w-[220px] max-w-md">
          <p className="font-medium text-ink">{a.title}</p>
          {a.summary && <p className="line-clamp-2 text-xs text-ink-muted">{a.summary}</p>}
        </div>
      ),
    },
    { key: 'module', header: 'Type', cell: (a) => <Badge tone="blue">{moduleLabel(a.module)}</Badge> },
    { key: 'step', header: 'Step', cell: (a) => <span className="whitespace-nowrap text-xs">{a.step_no} of {a.total_steps}</span> },
    {
      key: 'age',
      header: tab === 'pending' ? 'Waiting' : 'Updated',
      cell: (a) => (
        <span className="whitespace-nowrap text-xs" title={formatDateTime(a.decided_at ?? a.created_at)}>
          {fromNow(tab === 'pending' ? a.created_at : a.decided_at ?? a.created_at)}
        </span>
      ),
    },
    { key: 'status', header: 'Status', cell: (a) => <StatusBadge status={a.status} /> },
  ];

  return (
    <div>
      <PageHeader
        title="Approvals"
        subtitle="Requests from across the HRMS waiting for your decision. The source module is updated as soon as you decide."
      />

      <Tabs
        className="mb-4"
        value={tab}
        onChange={(k) => {
          setTab(k as TabKey);
          setSelected(new Set());
          setModuleFilter('');
        }}
        tabs={[
          { key: 'pending', label: 'Pending', count: pending.data?.items.length },
          { key: 'decided', label: 'Decided' },
          { key: 'submitted', label: 'Submitted by me' },
        ]}
      />

      <FilterBar>
        <SearchInput value={q} onChange={setQ} placeholder="Search requester or request…" className="w-full sm:w-72" />
        <Select
          aria-label="Filter by type"
          className="w-full sm:w-52"
          placeholder="All types"
          value={moduleFilter}
          onChange={(e) => setModuleFilter(e.target.value)}
          options={moduleOptions}
        />
        {selected.size > 0 && (
          <div className="ml-auto flex items-center gap-2">
            <span className="text-sm text-ink-muted">{selected.size} selected</span>
            <Button variant="success" icon={<CheckCheck className="h-4 w-4" />} onClick={() => setBulkOpen(true)}>
              Approve selected
            </Button>
          </div>
        )}
      </FilterBar>

      <DataTable
        columns={columns}
        rows={rows}
        rowKey={(a) => a.id}
        loading={active.isLoading}
        error={active.isError ? apiErrorMessage(active.error) : null}
        onRetry={() => active.refetch()}
        onRowClick={(a) => setOpenId(a.id)}
        empty={
          <EmptyState
            icon={Inbox}
            title={tab === 'pending' ? "You're all caught up" : tab === 'decided' ? 'No decisions yet' : 'You have not submitted any requests needing approval'}
            description={
              tab === 'pending'
                ? 'New leave, regularisation, swap, reimbursement and other requests from your team will appear here.'
                : moduleFilter || q
                  ? 'Try clearing the filters.'
                  : undefined
            }
          />
        }
      />

      <ApprovalDrawer id={openId} onClose={() => setOpenId(null)} />

      <ConfirmDialog
        open={bulkOpen}
        onClose={() => setBulkOpen(false)}
        onConfirm={() => bulk.mutate(Array.from(selected))}
        loading={bulk.isPending}
        tone="success"
        title={`Approve ${selected.size} request${selected.size === 1 ? '' : 's'}?`}
        message="Each request is approved individually. Requests already actioned by another approver will be skipped and reported."
        confirmLabel="Approve all"
      />
    </div>
  );
}

function ApprovalDrawer({ id, onClose }: { id: string | null; onClose: () => void }) {
  const { user, can } = usePermissions();
  const qc = useQueryClient();
  const detail = useApproval(id);
  const [comment, setComment] = useState('');
  const [confirm, setConfirm] = useState<'approve' | 'reject' | null>(null);
  const a = detail.data;

  const refresh = () => {
    qc.invalidateQueries({ queryKey: keys.approvals });
    qc.invalidateQueries({ queryKey: keys.notifications });
  };

  const decide = useMutation({
    mutationFn: (v: { decision: 'approve' | 'reject'; comment?: string }) =>
      v.decision === 'approve' ? approvalsApi.approve(id!, v.comment) : approvalsApi.reject(id!, v.comment ?? ''),
    onSuccess: (_d, v) => {
      toast.success(v.decision === 'approve' ? 'Approved — the requester has been notified' : 'Rejected — the requester has been notified');
      setConfirm(null);
      setComment('');
      refresh();
      onClose();
    },
    onError: (err) => {
      handleDecisionError(err);
      setConfirm(null);
      refresh();
    },
  });

  const isMine = a?.requester_id === user?.employee_id;
  const canAct = a?.status === 'pending' && !isMine && can('approvals.decide');
  const metaEntries = Object.entries(a?.meta ?? {}).filter(([, v]) => v !== null && v !== undefined && v !== '');

  return (
    <Drawer
      open={!!id}
      onClose={() => {
        setComment('');
        onClose();
      }}
      title="Approval details"
      width="lg"
      footer={
        canAct ? (
          <>
            <Button variant="outline" icon={<XCircle className="h-4 w-4" />} onClick={() => setConfirm('reject')}>
              Reject
            </Button>
            <Button variant="success" icon={<CheckCircle2 className="h-4 w-4" />} onClick={() => setConfirm('approve')}>
              Approve
            </Button>
          </>
        ) : undefined
      }
    >
      {detail.isLoading && (
        <div className="space-y-3">
          <Skeleton className="h-6 w-2/3" />
          <Skeleton className="h-4 w-1/2" />
          <Skeleton className="h-28 w-full" />
        </div>
      )}
      {detail.isError && <ErrorState message={apiErrorMessage(detail.error)} onRetry={() => detail.refetch()} />}
      {a && (
        <div className="space-y-5">
          <div className="flex items-start gap-3">
            <Avatar name={a.requester?.name} src={a.requester?.photo_url} size="lg" />
            <div className="min-w-0">
              <p className="text-base font-semibold text-ink">{a.title}</p>
              <p className="text-sm text-ink-muted">
                {a.requester?.name} · {a.requester?.employee_code}
                {a.requester?.department ? ` · ${a.requester.department}` : ''}
              </p>
              <div className="mt-2 flex flex-wrap gap-2">
                <StatusBadge status={a.status} />
                <Badge tone="blue">{moduleLabel(a.module)}</Badge>
              </div>
            </div>
          </div>

          {a.status !== 'pending' && (
            <Alert tone={a.status === 'approved' ? 'green' : a.status === 'rejected' ? 'red' : 'blue'} title={`Already ${a.status}`}>
              {a.decided_by === user?.employee_id ? 'You' : 'Another approver'} {a.status} this request{a.decided_at ? ` ${fromNow(a.decided_at)}` : ''}.
              {a.decision_comment ? ` Comment: “${a.decision_comment}”` : ''} No further action is needed.
            </Alert>
          )}
          {a.status === 'pending' && isMine && (
            <Alert tone="amber" title="This is your own request">
              Self-approval is not allowed. It is waiting for another approver.
            </Alert>
          )}
          {a.status === 'pending' && !isMine && !can('approvals.decide') && <Alert tone="blue">You can view this request but your role cannot decide it.</Alert>}

          {a.summary && <p className="text-sm text-ink-soft">{a.summary}</p>}

          <Card padded={false} className="p-4">
            <DescriptionList
              items={[
                { label: 'Request type', value: titleCase(a.entity_type) },
                { label: 'Approval step', value: `${a.step_no} of ${a.total_steps}` },
                { label: 'Submitted', value: `${formatDateTime(a.created_at)} (${fromNow(a.created_at)})` },
                { label: 'Decided', value: a.decided_at ? formatDateTime(a.decided_at) : '—', hidden: !a.decided_at },
                ...metaEntries.map(([k, v]) => ({ label: titleCase(k), value: formatMeta(v) })),
              ]}
            />
          </Card>

          {a.link && (
            <Link to={a.link} className="inline-flex items-center gap-1.5 text-sm font-medium text-brand-600 hover:underline" onClick={onClose}>
              <ExternalLink className="h-4 w-4" /> View full record
            </Link>
          )}

          {canAct && (
            <Field label="Comment (optional for approve, required for reject)" htmlFor="apr-comment">
              <Textarea id="apr-comment" value={comment} onChange={(e) => setComment(e.target.value)} placeholder="Add context for the requester…" />
            </Field>
          )}
        </div>
      )}

      <ConfirmDialog
        open={confirm === 'approve'}
        onClose={() => setConfirm(null)}
        onConfirm={() => decide.mutate({ decision: 'approve', comment: comment.trim() || undefined })}
        loading={decide.isPending}
        tone="success"
        title="Approve this request?"
        message={
          <>
            <strong>{a?.title}</strong> will be approved{a && a.step_no < a.total_steps ? ' and move to the next approval step' : ''}. The requester is notified immediately.
          </>
        }
        confirmLabel="Approve"
      />
      <ConfirmDialog
        open={confirm === 'reject'}
        onClose={() => setConfirm(null)}
        onConfirm={(reason) => decide.mutate({ decision: 'reject', comment: reason })}
        loading={decide.isPending}
        tone="danger"
        requireReason
        reasonLabel="Reason for rejection (shared with the requester)"
        title="Reject this request?"
        message={<strong>{a?.title}</strong>}
        confirmLabel="Reject"
      />
    </Drawer>
  );
}

function formatMeta(v: unknown): string {
  if (typeof v === 'boolean') return v ? 'Yes' : 'No';
  if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)) return formatDate(v);
  if (Array.isArray(v)) return v.join(', ');
  if (typeof v === 'object' && v) return JSON.stringify(v);
  return String(v);
}
