import { useEffect, useState } from 'react';
import { Alert, Badge, Button, DataTable, EmptyState, Field, FilterBar, Modal, PageHeader, SearchInput, Select, StatusBadge, Tabs, Textarea, type Column } from '@/components/ui';
import { Can } from '@/auth/guards';
import { apiErrorMessage } from '@/lib/http';
import { formatDateTime } from '@/lib/utils';
import { useCaptureLogs, useQuarantine, useResolveCapture } from '../api';
import { SOURCE_LABEL } from '../constants';
import { EmployeeCell, EmployeeSelect } from '../components/shared';
import type { CaptureLog } from '../types';

const REASON: Record<string, string> = {
  UNMAPPED_CARD: 'Unmapped card',
  REVOKED_CARD: 'Revoked card',
  IDENTIFY_FAILED: 'Identification failed',
  CLOCK_SKEW: 'Device clock skew',
  DEVICE_REVOKED: 'Revoked device',
  PERIOD_LOCKED: 'Period locked',
};

export default function CapturePage() {
  const [tab, setTab] = useState('open');
  return (
    <div>
      <PageHeader title="Capture logs & quarantine" subtitle="Raw captures are immutable. Unresolved captures (bad card or code) are never guessed — resolve them to an employee or discard, with an audited note." />
      <Tabs className="mb-4" value={tab} onChange={setTab} tabs={[{ key: 'open', label: 'Quarantine — unresolved' }, { key: 'resolved', label: 'Resolved' }, { key: 'logs', label: 'All capture logs' }]} />
      {tab === 'logs' ? <Logs /> : <Quarantine resolved={tab === 'resolved'} />}
    </div>
  );
}

function Quarantine({ resolved }: { resolved: boolean }) {
  const [page, setPage] = useState(1);
  const list = useQuarantine({ resolved, page });
  const [target, setTarget] = useState<CaptureLog | null>(null);
  const [form, setForm] = useState({ action: 'assign' as 'assign' | 'discard', employee_id: '', note: '' });
  const resolve = useResolveCapture(() => setTarget(null));
  useEffect(() => {
    if (target) setForm({ action: target.employee ? 'assign' : 'assign', employee_id: target.employee?.id ?? '', note: '' });
  }, [target]);

  const columns: Column<CaptureLog>[] = [
    { key: 'time', header: 'Captured', cell: (c) => <div className="text-xs"><p>{formatDateTime(c.server_time)}</p>{c.clock_skew_s && Math.abs(c.clock_skew_s) > 60 ? <p className="text-amber-700">device {formatDateTime(c.device_time)} ({Math.round(c.clock_skew_s / 60)} min skew)</p> : null}</div> },
    { key: 'dev', header: 'Device', cell: (c) => <span className="text-sm">{c.device_name ?? '—'}</span> },
    { key: 'ch', header: 'Channel', cell: (c) => `${SOURCE_LABEL[c.channel]} · ${c.direction}` },
    { key: 'id', header: 'Identifier', cell: (c) => <span className="font-mono text-xs">{c.identifier_masked ?? '—'}</span> },
    { key: 'reason', header: 'Reason', cell: (c) => <Badge tone={c.reason === 'CLOCK_SKEW' ? 'amber' : 'red'}>{REASON[c.reason ?? ''] ?? c.reason}</Badge> },
    { key: 'emp', header: 'Employee', cell: (c) => (c.employee ? <EmployeeCell emp={c.employee} /> : <span className="text-ink-muted">Unresolved</span>) },
    resolved
      ? { key: 'res', header: 'Resolution', cell: (c) => (c.resolution ? <div className="text-xs"><StatusBadge status={c.resolution.status} /><p className="mt-1">{c.resolution.note}</p><p className="text-ink-muted">{c.resolution.by} · {formatDateTime(c.resolution.at)}</p></div> : '—') }
      : {
          key: 'act',
          header: '',
          align: 'right',
          cell: (c) => (
            <Can permission="devices.manage" fallback={<span className="text-xs text-ink-muted">Read-only</span>}>
              <Button size="sm" variant="outline" onClick={() => setTarget(c)}>
                Resolve
              </Button>
            </Can>
          ),
        },
  ];

  return (
    <>
      <DataTable columns={columns} rows={list.data?.items} rowKey={(c) => c.id} loading={list.isLoading} error={list.isError ? apiErrorMessage(list.error) : null} onRetry={() => list.refetch()} page={page} pageSize={list.data?.page_size} total={list.data?.total} onPageChange={setPage} empty={<EmptyState title={resolved ? 'Nothing resolved yet' : 'Quarantine is empty'} description={resolved ? undefined : 'All captures resolved to an employee.'} />} />
      <Modal
        open={!!target}
        onClose={() => setTarget(null)}
        title="Resolve quarantined capture"
        description={target ? `${REASON[target.reason ?? ''] ?? target.reason} · ${target.device_name ?? ''} · ${formatDateTime(target.server_time)}` : undefined}
        footer={
          <>
            <Button variant="outline" onClick={() => setTarget(null)}>
              Cancel
            </Button>
            <Button
              variant={form.action === 'discard' ? 'danger' : 'primary'}
              disabled={form.note.trim().length < 3 || (form.action === 'assign' && !form.employee_id)}
              loading={resolve.isPending}
              onClick={() => target && resolve.mutate({ id: target.id, action: form.action, employee_id: form.action === 'assign' ? form.employee_id : undefined, note: form.note.trim() })}
            >
              {form.action === 'assign' ? 'Assign & forward to attendance' : 'Discard capture'}
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <Field label="Action" required>
            <Select value={form.action} onChange={(e) => setForm({ ...form, action: e.target.value as 'assign' | 'discard' })} options={[{ value: 'assign', label: 'Assign to an employee' }, { value: 'discard', label: 'Discard (not a valid punch)' }]} />
          </Field>
          {form.action === 'assign' && (
            <>
              <Field label="Employee" required hint="Confirm identity with the ward in-charge before assigning.">
                <EmployeeSelect value={form.employee_id} onChange={(v) => setForm({ ...form, employee_id: v })} />
              </Field>
              <Alert tone="blue">A punch event is created with the original capture time and linked to this capture id. If the card is valid, map it on the Enrolment screen to stop further quarantines.</Alert>
            </>
          )}
          <Field label="Resolution note" required>
            <Textarea rows={3} value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} placeholder="How was this verified?" />
          </Field>
        </div>
      </Modal>
    </>
  );
}

function Logs() {
  const [status, setStatus] = useState('');
  const [channel, setChannel] = useState('');
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const logs = useCaptureLogs({ status, channel, q, page });
  const columns: Column<CaptureLog>[] = [
    { key: 'time', header: 'Server time', cell: (c) => <span className="text-xs">{formatDateTime(c.server_time)}</span> },
    { key: 'emp', header: 'Employee', cell: (c) => (c.employee ? <EmployeeCell emp={c.employee} /> : <span className="text-ink-muted">Unresolved</span>) },
    { key: 'dir', header: 'Direction', cell: (c) => (c.direction === 'in' ? 'In' : 'Out') },
    { key: 'dev', header: 'Device / channel', cell: (c) => <span className="text-xs">{c.device_name ?? '—'} · {SOURCE_LABEL[c.channel]}</span> },
    { key: 'st', header: 'Status', cell: (c) => <StatusBadge status={c.status} /> },
    { key: 'cid', header: 'Client punch id', cell: (c) => <span className="font-mono text-[11px] text-ink-muted">{c.client_punch_id}</span> },
    { key: 'note', header: 'Note', cell: (c) => (c.reason ? <span className="text-xs">{REASON[c.reason] ?? c.reason}</span> : '—') },
  ];
  return (
    <>
      <FilterBar>
        <SearchInput value={q} onChange={(v) => { setQ(v); setPage(1); }} placeholder="Search employee or punch id…" />
        <Select aria-label="Status" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }} options={[{ value: 'ingested', label: 'Ingested' }, { value: 'duplicate', label: 'Duplicate' }, { value: 'quarantined', label: 'Quarantined' }]} placeholder="Any status" />
        <Select aria-label="Channel" value={channel} onChange={(e) => { setChannel(e.target.value); setPage(1); }} options={[{ value: 'kiosk', label: 'Kiosk' }, { value: 'card', label: 'Access card' }]} placeholder="Any channel" />
      </FilterBar>
      <DataTable columns={columns} rows={logs.data?.items} rowKey={(c) => c.id} loading={logs.isLoading} error={logs.isError ? apiErrorMessage(logs.error) : null} onRetry={() => logs.refetch()} page={page} pageSize={logs.data?.page_size} total={logs.data?.total} onPageChange={setPage} dense empty={<EmptyState title="No capture logs" />} />
    </>
  );
}
