import { useState } from 'react';
import { CheckCircle2, ClipboardCheck, FileSignature } from 'lucide-react';
import { Button, Card, CardHeader, Checkbox, DataTable, EmptyState, ErrorState, Modal, PageHeader, Skeleton, StatusBadge } from '@/components/ui';
import { usePermissions } from '@/auth/store';
import { apiErrorMessage } from '@/lib/http';
import { formatDate, formatDateTime } from '@/lib/utils';
import { useCampaignAction, useCampaigns, useSignatureRequests } from '../api';
import type { AckCampaign, SignatureRequest } from '../types';
import { EmployeeCredentialsPanel, EmployeeDocumentsPanel } from '../components/EmployeePanels';
import { SignModal, SignersList } from './Signatures';

export function MyDocumentsPage() {
  const { user } = usePermissions();
  return (
    <div>
      <PageHeader title="My documents" subtitle="Your HR documents and the required-documents checklist for your role. Uploads are verified by HR." />
      {user ? <EmployeeDocumentsPanel employeeId={user.employee_id} /> : null}
    </div>
  );
}

export function MyCredentialsPage() {
  const { user } = usePermissions();
  return (
    <div>
      <PageHeader title="My credentials" subtitle="Licences, registrations and mandatory certifications. Renew before expiry — expired blocking credentials stop clinical rostering." />
      {user ? <EmployeeCredentialsPanel employeeId={user.employee_id} /> : null}
    </div>
  );
}

function AckModal({ c, onClose }: { c: AckCampaign | null; onClose: () => void }) {
  const act = useCampaignAction();
  const [ok, setOk] = useState(false);
  return (
    <Modal
      open={!!c}
      onClose={() => (setOk(false), onClose())}
      title="Acknowledge policy"
      description={c ? `${c.document_title} · ${c.version}` : undefined}
      footer={
        <>
          <Button variant="outline" onClick={() => (setOk(false), onClose())}>
            Cancel
          </Button>
          <Button disabled={!ok} loading={act.isPending} icon={<ClipboardCheck className="h-4 w-4" />} onClick={() => c && act.mutate({ id: c.id, action: 'acknowledge' }, { onSuccess: () => (setOk(false), onClose()) })}>
            Acknowledge
          </Button>
        </>
      }
    >
      {c && (
        <div className="space-y-4 text-sm">
          <div className="rounded-lg border border-slate-200 bg-slate-50 p-4 text-ink-soft">
            <p className="font-medium text-ink">{c.title}</p>
            <p className="mt-1">Demo preview of the policy document (version {c.version}). In production the full policy text is shown here.</p>
          </div>
          <p className="text-xs text-ink-muted">Due {formatDate(c.due_date)}. Your acknowledgement applies to this version only.</p>
          <Checkbox checked={ok} onChange={(e) => setOk(e.target.checked)} label={`I have read and understood “${c.document_title}” (${c.version}).`} />
        </div>
      )}
    </Modal>
  );
}

export function MySignPage() {
  const sigs = useSignatureRequests({ assignee: 'me' });
  const camps = useCampaigns(true);
  const [sign, setSign] = useState<SignatureRequest | null>(null);
  const [ack, setAck] = useState<AckCampaign | null>(null);
  const pending = (sigs.data ?? []).filter((r) => r.my_action);
  const pendingAcks = (camps.data ?? []).filter((c) => c.status === 'active' && !c.my_acknowledged);
  const history = (sigs.data ?? []).filter((r) => !r.my_action);
  const loading = sigs.isLoading || camps.isLoading;
  const error = sigs.error ?? camps.error;

  return (
    <div>
      <PageHeader title="Sign & acknowledge" subtitle="Documents awaiting your signature and policies awaiting your acknowledgement." />
      {loading ? (
        <Skeleton className="h-48" />
      ) : error ? (
        <Card>
          <ErrorState message={apiErrorMessage(error)} onRetry={() => (sigs.refetch(), camps.refetch())} />
        </Card>
      ) : (
        <div className="space-y-6">
          <Card>
            <CardHeader title={`Waiting for you (${pending.length + pendingAcks.length})`} />
            {pending.length + pendingAcks.length === 0 ? (
              <EmptyState icon={CheckCircle2} title="You're all caught up" description="Nothing needs your signature or acknowledgement right now." />
            ) : (
              <ul className="divide-y divide-slate-100">
                {pending.map((r) => (
                  <li key={r.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
                    <div>
                      <p className="font-medium text-ink">{r.title}</p>
                      <p className="text-xs text-ink-muted">
                        {r.my_action === 'sign' ? 'Signature' : 'Acknowledgement'} requested by {r.created_by_name} · due {formatDate(r.deadline)}
                      </p>
                    </div>
                    <Button icon={<FileSignature className="h-4 w-4" />} onClick={() => setSign(r)}>
                      {r.my_action === 'sign' ? 'Review & sign' : 'Review & acknowledge'}
                    </Button>
                  </li>
                ))}
                {pendingAcks.map((c) => (
                  <li key={c.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
                    <div>
                      <p className="font-medium text-ink">{c.title}</p>
                      <p className="text-xs text-ink-muted">Policy acknowledgement · {c.version} · due {formatDate(c.due_date)}</p>
                    </div>
                    <Button variant="outline" icon={<ClipboardCheck className="h-4 w-4" />} onClick={() => setAck(c)}>
                      Acknowledge
                    </Button>
                  </li>
                ))}
              </ul>
            )}
          </Card>
          <div>
            <h2 className="mb-2 text-sm font-semibold text-ink">History</h2>
            <DataTable
              rows={history}
              rowKey={(r) => r.id}
              empty={<EmptyState title="No past requests" />}
              columns={[
                { key: 't', header: 'Document', cell: (r) => <div><p className="font-medium text-ink">{r.title}</p><p className="text-xs text-ink-muted">v{r.version_no}</p></div> },
                { key: 's', header: 'Parties', cell: (r) => <SignersList r={r} /> },
                { key: 'st', header: 'State', cell: (r) => <StatusBadge status={r.state} /> },
                { key: 'u', header: 'Last update', cell: (r) => formatDateTime(r.events[0]?.at) },
              ]}
            />
          </div>
          {(camps.data ?? []).some((c) => c.my_acknowledged) && (
            <Card>
              <CardHeader title="Policies you have acknowledged" />
              <ul className="space-y-1 text-sm">
                {(camps.data ?? [])
                  .filter((c) => c.my_acknowledged)
                  .map((c) => (
                    <li key={c.id} className="flex items-center gap-2">
                      <CheckCircle2 className="h-4 w-4 text-emerald-600" aria-hidden /> {c.title} <span className="text-xs text-ink-muted">({c.version})</span>
                    </li>
                  ))}
              </ul>
            </Card>
          )}
        </div>
      )}
      <SignModal r={sign} onClose={() => setSign(null)} />
      <AckModal c={ack} onClose={() => setAck(null)} />
    </div>
  );
}
