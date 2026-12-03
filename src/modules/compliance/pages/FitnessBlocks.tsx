import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Ban, ShieldCheck } from 'lucide-react';
import { Alert, Badge, Button, DataTable, EmptyState, Field, Modal, PageHeader, Select, StatusBadge, Tabs, Textarea, ConfirmDialog } from '@/components/ui';
import { usePermissions } from '@/auth/store';
import { apiErrorMessage } from '@/lib/http';
import { formatDateTime } from '@/lib/utils';
import { useFitnessBlocks, useOverrideBlock, useRevokeOverride } from '../api';
import type { FitnessBlock } from '../types';

const HOURS = [
  { value: '4', label: '4 hours' },
  { value: '12', label: '12 hours (one shift)' },
  { value: '24', label: '24 hours' },
  { value: '72', label: '72 hours' },
  { value: '168', label: '7 days (maximum)' },
];

function OverrideModal({ block, onClose }: { block: FitnessBlock | null; onClose: () => void }) {
  const ov = useOverrideBlock();
  const [reason, setReason] = useState('');
  const [hours, setHours] = useState('12');
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    if (block) {
      setReason('');
      setHours('12');
      setErr(null);
    }
  }, [block]);
  return (
    <Modal
      open={!!block}
      onClose={onClose}
      title="Temporary override"
      description={block ? `${block.employee?.name} · ${block.requirement_name}` : undefined}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="danger"
            loading={ov.isPending}
            onClick={() => {
              if (reason.trim().length < 10) return setErr('Explain why the override is safe (min 10 characters)');
              block && ov.mutate({ id: block.id, reason: reason.trim(), hours: Number(hours) }, { onSuccess: onClose });
            }}
          >
            Grant override
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Alert tone="amber" title="Restricted & audited">
          The override is time-boxed and recorded with your name and reason. The block re-applies automatically when it lapses; it clears permanently only after renewal and re-verification.
        </Alert>
        <Field label="Duration" required>
          <Select value={hours} onChange={(e) => setHours(e.target.value)} options={HOURS} />
        </Field>
        <Field label="Reason" required error={err ?? undefined}>
          <Textarea value={reason} onChange={(e) => (setReason(e.target.value), setErr(null))} placeholder="e.g. Renewal certificate sighted, awaiting registry update; patient-safety lead approved" rows={4} />
        </Field>
      </div>
    </Modal>
  );
}

export function FitnessBlocksPage() {
  const [tab, setTab] = useState<'active' | 'all'>('active');
  const q = useFitnessBlocks(tab);
  const { can } = usePermissions();
  const [override, setOverride] = useState<FitnessBlock | null>(null);
  const [revoke, setRevoke] = useState<FitnessBlock | null>(null);
  const rev = useRevokeOverride();
  return (
    <div>
      <PageHeader title="Fitness-to-work blocks" subtitle="Staff blocked from clinical rostering and duty assignment because a blocking credential lapsed. Shifts and Attendance enforce these blocks." />
      <Tabs className="mb-4" value={tab} onChange={(k) => setTab(k as 'active' | 'all')} tabs={[{ key: 'active', label: 'Active' }, { key: 'all', label: 'All (incl. history)' }]} />
      <DataTable
        rows={q.data}
        rowKey={(b) => b.id}
        loading={q.isLoading}
        error={q.error ? apiErrorMessage(q.error) : null}
        onRetry={() => q.refetch()}
        empty={<EmptyState icon={ShieldCheck} title="No blocks" description="Nobody in your scope is currently blocked from clinical duty." />}
        columns={[
          { key: 'e', header: 'Employee', cell: (b) => <Link to={`/compliance/employees/${b.employee_id}/credentials`} className="font-medium text-ink hover:underline">{b.employee?.name}<span className="block text-xs font-normal text-ink-muted">{b.employee?.designation} · {b.employee?.department}</span></Link> },
          { key: 'r', header: 'Why', cell: (b) => <div className="max-w-sm"><p className="text-ink">{b.requirement_name}</p><p className="text-xs text-ink-muted">{b.reason}</p></div> },
          { key: 's', header: 'Blocked duties', cell: (b) => <div className="flex flex-wrap gap-1">{b.scope.map((s) => <Badge key={s} tone="gray">{s.replace(/_/g, ' ')}</Badge>)}</div> },
          { key: 'at', header: 'Raised', cell: (b) => formatDateTime(b.raised_at) },
          {
            key: 'st',
            header: 'State',
            cell: (b) => (
              <div>
                <StatusBadge status={b.state === 'active' ? 'blocked' : b.state === 'overridden' ? 'warning' : 'resolved'} label={b.state === 'active' ? 'Blocked' : b.state === 'overridden' ? 'Overridden' : 'Cleared'} />
                {b.state === 'overridden' && <p className="mt-1 text-xs text-ink-muted">until {formatDateTime(b.override_until)} · {b.override_by_name}<br />“{b.override_reason}”</p>}
                {b.state === 'cleared' && <p className="mt-1 text-xs text-ink-muted">{formatDateTime(b.cleared_at)} · {b.cleared_reason}</p>}
              </div>
            ),
          },
          {
            key: 'a',
            header: '',
            cell: (b) =>
              !can('compliance.manage') || b.state === 'cleared' ? null : b.state === 'overridden' ? (
                <Button size="sm" variant="outline" onClick={() => setRevoke(b)}>
                  Revoke override
                </Button>
              ) : (
                <Button size="sm" variant="outline" icon={<Ban className="h-3.5 w-3.5" />} onClick={() => setOverride(b)}>
                  Override…
                </Button>
              ),
          },
        ]}
      />
      <OverrideModal block={override} onClose={() => setOverride(null)} />
      <ConfirmDialog
        open={!!revoke}
        onClose={() => setRevoke(null)}
        title="Revoke override?"
        message={`${revoke?.employee?.name} will be blocked from clinical rostering again immediately.`}
        tone="danger"
        confirmLabel="Revoke"
        loading={rev.isPending}
        onConfirm={() => revoke && rev.mutate(revoke.id, { onSuccess: () => setRevoke(null) })}
      />
    </div>
  );
}
