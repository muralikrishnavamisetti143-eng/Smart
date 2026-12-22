import { useEffect, useState } from 'react';
import { Ban, Check, CheckCircle2, Clock, Eye, Inbox, MapPin, TimerOff, X } from 'lucide-react';
import {
  Alert,
  Badge,
  Button,
  Card,
  Checkbox,
  ConfirmDialog,
  DataTable,
  EmptyState,
  Field,
  Input,
  Modal,
  PageHeader,
  Select,
  StatCard,
  StatusBadge,
  Textarea,
  type Column,
  type Tone,
} from '@/components/ui';
import { toOptions, useDepartments } from '@/api/lookups';
import { apiErrorMessage } from '@/lib/http';
import { formatDateTime } from '@/lib/utils';
import { FenceMap } from '../components/FenceMap';
import { fmtBizDate } from '../time';
import { KIND_TONE, MODE_OPTIONS, useDecideGeoRequest, useGeoInbox, type GeoInboxQuery, type GeoRequest } from '../geoRequestsApi';

const STATUS_OPTIONS = [
  { value: 'all', label: 'All statuses' },
  { value: 'pending', label: 'Pending' },
  { value: 'approved', label: 'Approved' },
  { value: 'rejected', label: 'Rejected' },
  { value: 'expired', label: 'Auto expired' },
  { value: 'cancelled', label: 'Withdrawn' },
];

const DATE_TONE: Record<string, Tone> = { pending: 'amber', approved: 'green', rejected: 'red', expired: 'gray', cancelled: 'gray' };

export function DateChips({ r, max = 6 }: { r: GeoRequest; max?: number }) {
  const shown = r.days.slice(0, max);
  return (
    <div className="mt-1 flex flex-wrap gap-1">
      {shown.map((d) => (
        <Badge key={d.date} tone={DATE_TONE[d.status] ?? 'gray'} className="!px-1.5 !py-0 text-[11px]">
          <span title={d.status}>{fmtBizDate(d.date, 'DD MMM')}</span>
        </Badge>
      ))}
      {r.days.length > max && <span className="text-[11px] text-ink-muted">+{r.days.length - max} more</span>}
    </div>
  );
}

export function RequestStatus({ r }: { r: GeoRequest }) {
  if (r.status === 'pending') return <StatusBadge status="pending" label={`${r.pending_count} pending`} />;
  if (r.status === 'partially_approved') return <StatusBadge status="approved" label={`${r.approved_count} approved · ${r.rejected_count + r.expired_count} not`} />;
  if (r.status === 'expired') return <StatusBadge status="expired" label="Auto expired" />;
  if (r.status === 'cancelled') return <StatusBadge status="cancelled" label="Withdrawn" />;
  return <StatusBadge status={r.status} />;
}

const days = (n: number) => `${n} day${n === 1 ? '' : 's'}`;

export default function GeoApprovalsPage() {
  const departments = useDepartments();
  const [draft, setDraft] = useState<GeoInboxQuery>({ status: 'pending' });
  const [query, setQuery] = useState<GeoInboxQuery>({ status: 'pending' });
  const [page, setPage] = useState(1);
  const [viewing, setViewing] = useState<GeoRequest | null>(null);
  const [rejecting, setRejecting] = useState<GeoRequest | null>(null);
  const inbox = useGeoInbox({ ...query, page });
  const decide = useDecideGeoRequest(() => setRejecting(null));
  const counts = inbox.data?.counts;

  const apply = (next?: Partial<GeoInboxQuery>) => {
    const q = { ...draft, ...next };
    setDraft(q);
    setQuery(q);
    setPage(1);
  };

  // keep the open modal in sync with refreshed data
  useEffect(() => {
    if (viewing) {
      const fresh = inbox.data?.items.find((i) => i.id === viewing.id);
      if (fresh && fresh !== viewing) setViewing(fresh);
    }
  }, [inbox.data, viewing]);

  const columns: Column<GeoRequest>[] = [
    {
      key: 'emp',
      header: 'Employee',
      cell: (r) => (
        <div className="min-w-[9rem]">
          <p className="font-medium text-ink">{r.employee_name ?? '—'}</p>
          <p className="text-xs text-ink-muted">{r.employee_code ?? ''}</p>
        </div>
      ),
    },
    { key: 'dept', header: 'Department', cell: (r) => r.department ?? '—' },
    { key: 'mode', header: 'Mode', cell: (r) => <span className="whitespace-nowrap" title={r.policy_name ?? undefined}>{r.mode_label}</span> },
    {
      key: 'loc',
      header: 'Requested location',
      cell: (r) => (
        <div className="min-w-[12rem]">
          <Badge tone={KIND_TONE[r.kind]}>
            {r.kind_label} · {days(r.dates.length)}
          </Badge>
          <DateChips r={r} />
          {r.kind === 'location_change' && r.requested_location && (
            <p className="mt-1 inline-flex items-center gap-1 text-xs text-ink-soft">
              <MapPin className="h-3 w-3" aria-hidden /> {r.requested_location}
            </p>
          )}
        </div>
      ),
    },
    { key: 'lat', header: 'Latitude', cell: (r) => (r.lat != null ? r.lat.toFixed(5) : '—') },
    { key: 'lng', header: 'Longitude', cell: (r) => (r.lng != null ? r.lng.toFixed(5) : '—') },
    { key: 'radius', header: 'Radius', cell: (r) => (r.radius_m != null ? `${r.radius_m} m` : '—') },
    { key: 'reason', header: 'Reason', cell: (r) => <span className="line-clamp-2 max-w-[14rem] text-xs" title={r.reason}>{r.reason}</span> },
    { key: 'at', header: 'Requested at', cell: (r) => <span className="whitespace-nowrap text-xs">{formatDateTime(r.created_at)}</span> },
    { key: 'status', header: 'Status', cell: (r) => <RequestStatus r={r} /> },
    {
      key: 'action',
      header: 'Action',
      cell: (r) => (
        <div className="flex items-center gap-1.5" onClick={(e) => e.stopPropagation()}>
          {r.can_decide && (
            <>
              <Button size="sm" variant="success" icon={<Check className="h-3.5 w-3.5" />} loading={decide.isPending && decide.variables?.id === r.id && decide.variables.decision === 'approve'} onClick={() => decide.mutate({ id: r.id, decision: 'approve' })}>
                Approve ({r.pending_count})
              </Button>
              <Button size="sm" variant="outline" icon={<X className="h-3.5 w-3.5" />} onClick={() => setRejecting(r)}>
                Reject ({r.pending_count})
              </Button>
            </>
          )}
          <Button size="icon" variant="ghost" aria-label="View request" onClick={() => setViewing(r)}>
            <Eye className="h-4 w-4" />
          </Button>
        </div>
      ),
    },
  ];

  return (
    <div>
      <PageHeader title="Geo Approvals" subtitle="Work from home, location change and GPS issue requests from your team. Approve or reject whole requests or individual dates." />

      <div className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">
        <StatCard label="Total Requests" value={counts?.total ?? '—'} icon={Inbox} tone="blue" onClick={() => apply({ status: 'all' })} />
        <StatCard label="Pending" value={counts?.pending ?? '—'} icon={Clock} tone="amber" onClick={() => apply({ status: 'pending' })} />
        <StatCard label="Approved" value={counts?.approved ?? '—'} icon={CheckCircle2} tone="green" onClick={() => apply({ status: 'approved' })} />
        <StatCard label="Rejected" value={counts?.rejected ?? '—'} icon={Ban} tone="red" onClick={() => apply({ status: 'rejected' })} />
        <StatCard label="Auto Expired" value={counts?.expired ?? '—'} icon={TimerOff} tone="gray" onClick={() => apply({ status: 'expired' })} />
      </div>

      <Card className="mb-4">
        <form
          className="grid grid-cols-1 items-end gap-3 sm:grid-cols-2 lg:grid-cols-6"
          onSubmit={(e) => {
            e.preventDefault();
            apply();
          }}
        >
          <Field label="Date">
            <Input type="date" value={draft.date ?? ''} onChange={(e) => setDraft({ ...draft, date: e.target.value })} />
          </Field>
          <Field label="Status">
            <Select value={draft.status ?? 'all'} onChange={(e) => setDraft({ ...draft, status: e.target.value })} options={STATUS_OPTIONS} />
          </Field>
          <Field label="Department">
            <Select value={draft.department_id ?? ''} onChange={(e) => setDraft({ ...draft, department_id: e.target.value })} options={toOptions(departments.data)} placeholder="All departments" />
          </Field>
          <Field label="Mode">
            <Select value={draft.mode ?? ''} onChange={(e) => setDraft({ ...draft, mode: e.target.value })} options={MODE_OPTIONS} placeholder="All modes" />
          </Field>
          <Field label="Search">
            <Input value={draft.q ?? ''} onChange={(e) => setDraft({ ...draft, q: e.target.value })} placeholder="Name or employee ID" />
          </Field>
          <div className="flex gap-2">
            <Button type="submit">Apply</Button>
            <Button
              variant="ghost"
              onClick={() => {
                setDraft({ status: 'pending' });
                setQuery({ status: 'pending' });
                setPage(1);
              }}
            >
              Reset
            </Button>
          </div>
        </form>
      </Card>

      <h2 className="mb-2 text-xs font-semibold uppercase tracking-wide text-ink-muted">Employee requests</h2>
      <DataTable
        columns={columns}
        rows={inbox.data?.items}
        rowKey={(r) => r.id}
        loading={inbox.isLoading}
        error={inbox.isError ? apiErrorMessage(inbox.error) : null}
        onRetry={() => inbox.refetch()}
        onRowClick={setViewing}
        page={page}
        pageSize={inbox.data?.page_size}
        total={inbox.data?.total}
        onPageChange={setPage}
        empty={<EmptyState title={query.status === 'pending' ? 'No pending requests' : 'No requests'} description={query.status === 'pending' ? 'Nothing is waiting for your decision.' : 'Nothing matches these filters.'} />}
      />

      <GeoRequestModal req={viewing} onClose={() => setViewing(null)} />
      <ConfirmDialog
        open={!!rejecting}
        onClose={() => setRejecting(null)}
        loading={decide.isPending}
        tone="danger"
        title={rejecting ? `Reject ${days(rejecting.pending_count)}?` : 'Reject'}
        message="The employee will be notified with your remarks."
        confirmLabel="Reject"
        requireReason
        reasonLabel="Remarks"
        onConfirm={(reason) => rejecting && decide.mutate({ id: rejecting.id, decision: 'reject', remarks: reason })}
      />
    </div>
  );
}

function GeoRequestModal({ req, onClose }: { req: GeoRequest | null; onClose: () => void }) {
  const [picked, setPicked] = useState<string[]>([]);
  const [remarks, setRemarks] = useState('');
  const [error, setError] = useState<string | null>(null);
  const decide = useDecideGeoRequest(() => {
    setRemarks('');
    setError(null);
  });
  const pending = req?.days.filter((d) => d.status === 'pending').map((d) => d.date) ?? [];
  const pendingKey = pending.join(',');

  useEffect(() => {
    setPicked(pendingKey ? pendingKey.split(',') : []);
    setError(null);
  }, [req?.id, pendingKey]);

  const act = (decision: 'approve' | 'reject') => {
    if (!req || !picked.length) return;
    if (decision === 'reject' && remarks.trim().length < 3) {
      setError('Remarks are required to reject');
      return;
    }
    decide.mutate({ id: req.id, decision, dates: picked, remarks: remarks.trim() || undefined });
  };

  const hasPoint = req?.lat != null && req?.lng != null;

  return (
    <Modal
      open={!!req}
      onClose={onClose}
      size="xl"
      title={req ? `${req.kind_label} request` : ''}
      description={req ? `${req.employee_name ?? ''}${req.employee_code ? ` (${req.employee_code})` : ''} · ${req.department ?? '—'} · ${req.mode_label}` : undefined}
      footer={
        req?.can_decide ? (
          <>
            <Button variant="outline" icon={<X className="h-4 w-4" />} disabled={!picked.length} loading={decide.isPending && decide.variables?.decision === 'reject'} onClick={() => act('reject')}>
              Reject ({picked.length})
            </Button>
            <Button variant="success" icon={<Check className="h-4 w-4" />} disabled={!picked.length} loading={decide.isPending && decide.variables?.decision === 'approve'} onClick={() => act('approve')}>
              Approve ({picked.length})
            </Button>
          </>
        ) : (
          <Button variant="outline" onClick={onClose}>
            Close
          </Button>
        )
      }
    >
      {req && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone={KIND_TONE[req.kind]}>{req.kind_label}</Badge>
            <RequestStatus r={req} />
            <span className="text-xs text-ink-muted">Requested {formatDateTime(req.created_at)}</span>
          </div>
          {req.status === 'pending' && !req.can_decide && <Alert tone="blue">You can view this request but are not its approver.</Alert>}

          <div>
            <p className="text-xs font-medium text-ink-muted">Reason</p>
            <p className="mt-0.5 text-sm text-ink">{req.reason}</p>
          </div>

          {req.kind === 'location_change' && (
            <div>
              <p className="mb-1 text-xs font-medium text-ink-muted">
                Requested location: <span className="text-ink">{req.requested_location}</span>
                {hasPoint && ` · ${req.lat!.toFixed(5)}, ${req.lng!.toFixed(5)}`} · radius {req.radius_m} m
              </p>
              {hasPoint ? (
                <FenceMap height={260} draft={{ shape: 'circle', center: { lat: req.lat!, lng: req.lng! }, radius_m: req.radius_m ?? 100, polygon: [] }} fitKey={req.id} />
              ) : (
                <p className="text-xs text-ink-muted">Coordinates removed after the retention period.</p>
              )}
            </div>
          )}

          <div>
            <p className="mb-1 text-xs font-medium text-ink-muted">Dates</p>
            <div className="divide-y divide-slate-100 rounded-lg border border-slate-200">
              {req.days.map((d) => (
                <div key={d.date} className="flex items-center justify-between gap-2 px-3 py-2 text-sm">
                  {req.can_decide && d.status === 'pending' ? (
                    <Checkbox
                      checked={picked.includes(d.date)}
                      onChange={(e) => setPicked(e.target.checked ? [...picked, d.date] : picked.filter((x) => x !== d.date))}
                      label={fmtBizDate(d.date)}
                    />
                  ) : (
                    <span className="text-ink">{fmtBizDate(d.date)}</span>
                  )}
                  <StatusBadge status={d.status} label={d.status === 'expired' ? 'Auto expired' : d.status === 'cancelled' ? 'Withdrawn' : undefined} />
                </div>
              ))}
            </div>
          </div>

          {req.can_decide && (
            <Field label="Remarks" hint="Required to reject; shared with the employee." error={error ?? undefined}>
              <Textarea value={remarks} onChange={(e) => setRemarks(e.target.value)} rows={2} />
            </Field>
          )}

          {req.decisions.length > 0 && (
            <div>
              <p className="mb-1 text-xs font-medium text-ink-muted">History</p>
              <ul className="space-y-1 text-xs text-ink-soft">
                {req.decisions.map((h, i) => (
                  <li key={i}>
                    <span className="font-medium capitalize">{h.decision}</span> {h.dates.map((x) => fmtBizDate(x, 'DD MMM')).join(', ')} · {formatDateTime(h.at)}
                    {h.remarks ? ` — “${h.remarks}”` : ''}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </Modal>
  );
}
