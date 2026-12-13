import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ChevronDown, ChevronUp, ClipboardCheck, ExternalLink, Headset, Inbox, MessageSquareWarning, Plus, UserMinus } from 'lucide-react';
import {
  Badge,
  Button,
  Card,
  CardHeader,
  DataTable,
  EmptyState,
  ErrorState,
  FilterBar,
  PageHeader,
  SearchInput,
  Select,
  StatusBadge,
  Tabs,
  Timeline,
  type Column,
} from '@/components/ui';
import { usePermissions } from '@/auth/store';
import { pathAvailable } from '@/auth/modules';
import { apiErrorMessage } from '@/lib/http';
import { useApiMutation } from '@/lib/query';
import { cn, dayjs, formatDate, formatDateTime, fromNow } from '@/lib/utils';
import { keys, separationApi, useMyClearanceTasks, useMyRequests, useRequestedApprovals } from '../api';
import { EssStatus, ListSkeleton, moduleLabel } from '../components/shared';
import type { ApprovalItem, MyRequestItem } from '../types';

const KIND_META = {
  helpdesk: { label: 'Help desk', icon: Headset, tone: 'teal' as const },
  case: { label: 'Feedback / complaint', icon: MessageSquareWarning, tone: 'purple' as const },
  separation: { label: 'Separation', icon: UserMinus, tone: 'amber' as const },
};

export default function MyRequestsPage() {
  const navigate = useNavigate();
  const { can } = usePermissions();
  const [tab, setTab] = useState<'requests' | 'approvals'>('requests');
  const [kind, setKind] = useState('');
  const [status, setStatus] = useState('open');
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const [expanded, setExpanded] = useState<string | null>(null);
  const list = useMyRequests({ kind: kind || undefined, status: status === 'all' ? undefined : status, q: q || undefined, page, page_size: 20 });
  const approvals = useRequestedApprovals(tab === 'approvals');

  const apprColumns: Column<ApprovalItem>[] = [
    {
      key: 'title',
      header: 'Request',
      cell: (a) => (
        <div className="min-w-[200px]">
          <p className="font-medium text-ink">{a.title}</p>
          {a.summary && <p className="text-xs text-ink-muted">{a.summary}</p>}
        </div>
      ),
    },
    { key: 'type', header: 'Type', cell: (a) => <Badge tone="blue">{moduleLabel(a.module)}</Badge> },
    { key: 'step', header: 'Step', cell: (a) => <span className="text-xs">{a.step_no} of {a.total_steps}</span> },
    { key: 'status', header: 'Status', cell: (a) => <StatusBadge status={a.status} /> },
    { key: 'sub', header: 'Submitted', cell: (a) => <span className="whitespace-nowrap text-xs">{fromNow(a.created_at)}</span> },
    {
      key: 'dec',
      header: 'Decision note',
      cell: (a) => <span className="text-xs">{a.decision_comment ?? (a.decided_at ? formatDateTime(a.decided_at) : '—')}</span>,
    },
  ];

  return (
    <div>
      <PageHeader
        title="My Requests"
        subtitle="Everything you've raised — help-desk tickets, feedback and complaints, separation and approval requests — in one place."
        actions={
          can('self.requests.create') ? (
            <>
              <Button variant="outline" icon={<MessageSquareWarning className="h-4 w-4" />} onClick={() => navigate('/feedback/new')}>
                Feedback
              </Button>
              <Button icon={<Plus className="h-4 w-4" />} onClick={() => navigate('/helpdesk/new')}>
                Raise a request
              </Button>
            </>
          ) : undefined
        }
      />

      <ClearanceTasksForMe />

      <Tabs
        className="mb-4"
        value={tab}
        onChange={(k) => setTab(k as 'requests' | 'approvals')}
        tabs={[
          { key: 'requests', label: 'Tickets & cases', count: list.data?.total },
          { key: 'approvals', label: 'Leave, claims & other approvals' },
        ]}
      />

      {tab === 'requests' && (
        <>
          <FilterBar>
            <SearchInput
              value={q}
              onChange={(v) => {
                setQ(v);
                setPage(1);
              }}
              placeholder="Search title or ref…"
              className="w-full sm:w-72"
            />
            <Select
              aria-label="Type"
              className="w-full sm:w-48"
              value={kind}
              placeholder="All types"
              onChange={(e) => {
                setKind(e.target.value);
                setPage(1);
              }}
              options={Object.entries(KIND_META).map(([k, m]) => ({ value: k, label: m.label }))}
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
                { value: 'open', label: 'Open' },
                { value: 'closed', label: 'Closed / done' },
                { value: 'all', label: 'All' },
              ]}
            />
          </FilterBar>

          {list.isLoading && <ListSkeleton />}
          {list.isError && (
            <Card>
              <ErrorState message={apiErrorMessage(list.error)} onRetry={() => list.refetch()} />
            </Card>
          )}
          {list.data && list.data.items.length === 0 && (
            <Card>
              <EmptyState
                icon={Inbox}
                title={status === 'open' ? 'No open requests' : 'Nothing found'}
                description="Requests you raise from the Help Desk, Feedback or Resignation pages are tracked here."
                action={
                  status === 'open' ? (
                    <Button variant="outline" size="sm" onClick={() => setStatus('all')}>
                      Show all
                    </Button>
                  ) : undefined
                }
              />
            </Card>
          )}
          {list.data && list.data.items.length > 0 && (
            <ul className="space-y-3">
              {list.data.items.map((r) => (
                <RequestRow key={`${r.kind}-${r.id}`} r={r} open={expanded === r.id} onToggle={() => setExpanded(expanded === r.id ? null : r.id)} />
              ))}
            </ul>
          )}
          {list.data && list.data.total > 20 && (
            <div className="mt-4 flex items-center justify-end gap-2 text-xs text-ink-muted">
              <span>
                Page {page} of {Math.ceil(list.data.total / 20)}
              </span>
              <Button size="sm" variant="outline" disabled={page <= 1} onClick={() => setPage(page - 1)}>
                Previous
              </Button>
              <Button size="sm" variant="outline" disabled={page * 20 >= list.data.total} onClick={() => setPage(page + 1)}>
                Next
              </Button>
            </div>
          )}
        </>
      )}

      {tab === 'approvals' && (
        <DataTable
          columns={apprColumns}
          rows={approvals.data?.items}
          rowKey={(a) => a.id}
          loading={approvals.isLoading}
          error={approvals.isError ? apiErrorMessage(approvals.error) : null}
          onRetry={() => approvals.refetch()}
          onRowClick={(a) => a.link && navigate(a.link)}
          empty={<EmptyState icon={Inbox} title="No approval requests" description="Leave, regularisation, swap, reimbursement and travel requests you submit show their approval status here." />}
        />
      )}
    </div>
  );
}

function RequestRow({ r, open, onToggle }: { r: MyRequestItem; open: boolean; onToggle: () => void }) {
  const m = KIND_META[r.kind];
  return (
    <li className="rounded-xl border border-slate-200 bg-white shadow-card">
      <button className="flex w-full items-start gap-3 p-4 text-left" onClick={onToggle} aria-expanded={open}>
        <span className="mt-0.5 rounded-lg bg-slate-100 p-2">
          <m.icon className="h-4 w-4 text-ink-soft" aria-hidden />
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex flex-wrap items-center gap-2">
            <span className="font-medium text-ink">{r.title}</span>
            <EssStatus status={r.status} />
          </span>
          <span className="mt-0.5 block text-xs text-ink-muted">
            <span className="font-mono">{r.ref_no}</span> · {r.category} · updated {fromNow(r.updated_at)}
          </span>
        </span>
        {open ? <ChevronUp className="h-4 w-4 shrink-0 text-ink-muted" /> : <ChevronDown className="h-4 w-4 shrink-0 text-ink-muted" />}
      </button>
      {open && (
        <div className="border-t border-slate-100 px-4 pb-4 pt-3">
          <Timeline
            items={r.timeline
              .slice()
              .reverse()
              .map((e) => ({ id: e.id, title: e.title, meta: `${e.actor ?? ''} · ${formatDateTime(e.at)}`, body: e.note }))}
          />
          <Link to={r.link} className="mt-3 inline-flex items-center gap-1.5 text-sm font-medium text-brand-600 hover:underline">
            <ExternalLink className="h-4 w-4" /> Open
          </Link>
        </div>
      )}
    </li>
  );
}

/** Clearance tasks routed to me (IT/Finance/Admin/Department owners) for colleagues who are leaving. */
function ClearanceTasksForMe() {
  const { user } = usePermissions();
  const tasks = useMyClearanceTasks(pathAvailable('/separations', user?.modules));
  const update = useApiMutation((v: { id: string; status: string }) => separationApi.updateTask(v.id, { status: v.status }), {
    invalidate: [keys.clearance, keys.separations],
    success: 'Clearance task updated',
  });
  const open = (tasks.data ?? []).filter((t) => t.status !== 'completed');
  if (!open.length) return null;
  return (
    <Card className="mb-6">
      <CardHeader title={<span className="flex items-center gap-2"><ClipboardCheck className="h-4 w-4 text-brand-600" /> Clearance tasks assigned to you</span>} subtitle="Exit clearance for colleagues who are leaving." />
      <ul className="divide-y divide-slate-100">
        {open.map((t) => {
          const overdue = dayjs(t.due_date).isBefore(dayjs().startOf('day'));
          return (
            <li key={t.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
              <div className="min-w-0">
                <p className="text-sm text-ink">
                  <Badge tone="blue" className="mr-2">{t.department}</Badge>
                  {t.title}
                </p>
                <p className={cn('mt-0.5 text-xs', overdue ? 'font-semibold text-red-600' : 'text-ink-muted')}>
                  {t.employee?.name} · due {formatDate(t.due_date)}
                  {overdue && ' · overdue'}
                </p>
              </div>
              <div className="flex items-center gap-2">
                <EssStatus status={t.status} />
                {t.status === 'pending' && (
                  <Button size="sm" variant="ghost" onClick={() => update.mutate({ id: t.id, status: 'in_progress' })}>
                    Start
                  </Button>
                )}
                <Button size="sm" variant="outline" loading={update.isPending && update.variables?.id === t.id} onClick={() => update.mutate({ id: t.id, status: 'completed' })}>
                  Mark done
                </Button>
              </div>
            </li>
          );
        })}
      </ul>
    </Card>
  );
}
