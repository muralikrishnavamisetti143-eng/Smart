/**
 * CONTRACT (used by Core HR's employee profile tabs — keep these exports and props):
 *   <EmployeeDocumentsPanel employeeId="emp_008" />    documents of one employee (list, upload, verify, versions, expiry)
 *   <EmployeeCredentialsPanel employeeId="emp_008" />  credentials/licences of one employee (add, verify, renew, expiry)
 * Both respect the viewer's permissions (server-computed flags):
 *   self → view + upload/renew own; HR (documents.verify/manage) → verify/reject with reason, upload;
 *   department head → read-only status (contents locked).
 */
import { useState } from 'react';
import { FileText, Lock, Plus, ShieldCheck, Upload } from 'lucide-react';
import { Alert, Button, Card, CardHeader, DataTable, Drawer, EmptyState, ErrorState, ProgressBar, Skeleton, type Column } from '@/components/ui';
import { apiErrorMessage } from '@/lib/http';
import { formatDate, formatDateTime } from '@/lib/utils';
import { useDocument, useEmployeeCredentials, useEmployeeDocuments } from '../api';
import type { ChecklistItem, ComplianceDocument, Credential } from '../types';
import { DocumentDetailView, UploadDocumentModal, VerifyDocumentActions } from './documents';
import { CredentialCard, CredentialFormModal, RenewCredentialModal, VerifyCredentialModal } from './credentials';
import { ComplianceStateBadge, DocStatusBadge, ExpiryText, SealedBadge } from './status';

export function ChecklistCard({ title, items, pct, subtitle }: { title: string; items: ChecklistItem[]; pct?: number | null; subtitle?: string }) {
  const tone = pct === null || pct === undefined ? 'blue' : pct >= 100 ? 'green' : pct >= 70 ? 'amber' : 'red';
  return (
    <Card>
      <CardHeader title={title} subtitle={subtitle} actions={pct !== undefined ? <span className="text-sm font-semibold text-ink">{pct === null ? '—' : `${pct}%`}</span> : undefined} />
      {pct !== undefined && <ProgressBar value={pct ?? 0} tone={tone} label={`${title} completeness`} />}
      {items.length === 0 ? (
        <p className="mt-3 text-sm text-ink-muted">No requirements apply to this employee.</p>
      ) : (
        <ul className="mt-3 divide-y divide-slate-100">
          {items.map((i) => (
            <li key={i.requirement_id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
              <div className="min-w-0">
                <p className="font-medium text-ink">
                  {i.name}
                  {i.blocking && <span className="ml-1.5 text-xs font-normal text-red-700">(blocking)</span>}
                </p>
                <p className="text-xs text-ink-muted">{i.detail}</p>
              </div>
              <ComplianceStateBadge state={i.state} />
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

function DocumentDrawer({ id, onClose }: { id: string | null; onClose: () => void }) {
  const q = useDocument(id ?? undefined);
  return (
    <Drawer open={!!id} onClose={onClose} title={q.data?.title ?? 'Document'} width="lg">
      <DocumentDetailView doc={q.data} loading={q.isLoading} error={q.error ? apiErrorMessage(q.error) : null} onRetry={() => q.refetch()} />
    </Drawer>
  );
}

export function EmployeeDocumentsPanel({ employeeId }: { employeeId: string }) {
  const q = useEmployeeDocuments(employeeId);
  const [upload, setUpload] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);

  if (q.isLoading)
    return (
      <div className="space-y-4">
        <Skeleton className="h-32 w-full" />
        <Skeleton className="h-64 w-full" />
      </div>
    );
  if (q.error) return <ErrorState message={apiErrorMessage(q.error)} onRetry={() => q.refetch()} />;
  const data = q.data!;
  const anyLocked = data.items.some((d) => d.locked);

  const columns: Column<ComplianceDocument>[] = [
    {
      key: 'title',
      header: 'Document',
      cell: (d) => (
        <div className="min-w-0">
          <p className="flex items-center gap-1.5 font-medium text-ink">
            {d.locked ? <Lock className="h-3.5 w-3.5 text-ink-muted" aria-label="Restricted" /> : <FileText className="h-3.5 w-3.5 text-brand-600" aria-hidden />}
            {d.title}
          </p>
          <p className="text-xs text-ink-muted">{d.type_name}</p>
        </div>
      ),
    },
    { key: 'status', header: 'Status', cell: (d) => <div className="flex flex-wrap gap-1"><DocStatusBadge status={d.status} />{d.sealed && <SealedBadge />}</div> },
    { key: 'expiry', header: 'Expiry', cell: (d) => <ExpiryText date={d.expiry_date} days={d.days_to_expiry} /> },
    { key: 'ver', header: 'Version', cell: (d) => `v${d.current_version_no}`, align: 'center' },
    { key: 'up', header: 'Uploaded', cell: (d) => <span title={formatDateTime(d.uploaded_at)}>{formatDate(d.uploaded_at)}</span> },
    { key: 'act', header: '', cell: (d) => <div onClick={(e) => e.stopPropagation()}><VerifyDocumentActions doc={d} /></div> },
  ];

  return (
    <div className="space-y-4">
      <ChecklistCard title="Required documents checklist" items={data.checklist} pct={data.completeness_pct} subtitle="Based on designation, department and employment type" />
      {anyLocked && (
        <Alert tone="amber" title="Some documents are restricted">
          Health, disciplinary and identity documents need an additional access grant. You can see their status, not their contents.
        </Alert>
      )}
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-semibold text-ink">Documents ({data.items.length})</h3>
        {data.can_upload && (
          <Button icon={<Upload className="h-4 w-4" />} onClick={() => setUpload(true)}>
            Upload document
          </Button>
        )}
      </div>
      <DataTable
        columns={columns}
        rows={data.items}
        rowKey={(d) => d.id}
        onRowClick={(d) => setOpenId(d.id)}
        empty={<EmptyState title="No documents yet" description="Uploaded documents appear here with their verification status." action={data.can_upload ? <Button onClick={() => setUpload(true)}>Upload the first document</Button> : undefined} />}
      />
      <DocumentDrawer id={openId} onClose={() => setOpenId(null)} />
      {data.can_upload && <UploadDocumentModal open={upload} onClose={() => setUpload(false)} employeeId={employeeId} />}
    </div>
  );
}

export function EmployeeCredentialsPanel({ employeeId }: { employeeId: string }) {
  const q = useEmployeeCredentials(employeeId);
  const [add, setAdd] = useState(false);
  const [verify, setVerify] = useState<Credential | null>(null);
  const [renew, setRenew] = useState<Credential | null>(null);
  const [resubmit, setResubmit] = useState<Credential | null>(null);

  if (q.isLoading)
    return (
      <div className="grid gap-4 md:grid-cols-2">
        <Skeleton className="h-40" />
        <Skeleton className="h-40" />
      </div>
    );
  if (q.error) return <ErrorState message={apiErrorMessage(q.error)} onRetry={() => q.refetch()} />;
  const data = q.data!;
  const block = data.fitness_block;

  return (
    <div className="space-y-4">
      {block && (
        <Alert tone={block.state === 'overridden' ? 'amber' : 'red'} title={block.state === 'overridden' ? 'Fitness-to-work block — temporarily overridden' : 'Blocked from clinical rostering'}>
          {block.reason}
          {block.state === 'overridden' && block.override_until && ` Override by ${block.override_by_name} until ${formatDateTime(block.override_until)}: “${block.override_reason}”.`}
        </Alert>
      )}
      <ChecklistCard title="Role requirements" items={data.requirements} pct={data.requirements.length ? Math.round((data.requirements.filter((r) => r.state === 'compliant' || r.state === 'expiring').length / data.requirements.length) * 100) : null} />
      <div className="flex items-center justify-between">
        <h3 className="flex items-center gap-2 text-sm font-semibold text-ink">
          <ShieldCheck className="h-4 w-4 text-brand-600" aria-hidden /> Credential wallet ({data.items.length})
        </h3>
        {data.can_add && (
          <Button icon={<Plus className="h-4 w-4" />} onClick={() => setAdd(true)}>
            Add credential
          </Button>
        )}
      </div>
      {data.items.length === 0 ? (
        <Card>
          <EmptyState title="No credentials on file" description="Licences, registrations and mandatory certifications appear here, soonest-expiring first." action={data.can_add ? <Button onClick={() => setAdd(true)}>Add credential</Button> : undefined} />
        </Card>
      ) : (
        <div className="grid gap-4 lg:grid-cols-2">
          {data.items.map((c) => (
            <CredentialCard key={c.id} cred={c} onVerify={() => setVerify(c)} onRenew={() => setRenew(c)} onResubmit={() => setResubmit(c)} />
          ))}
        </div>
      )}
      {data.can_add && <CredentialFormModal open={add} onClose={() => setAdd(false)} employeeId={employeeId} />}
      {resubmit && <CredentialFormModal open={!!resubmit} onClose={() => setResubmit(null)} employeeId={employeeId} existing={resubmit} />}
      {verify && <VerifyCredentialModal open={!!verify} onClose={() => setVerify(null)} cred={verify} />}
      {renew && <RenewCredentialModal open={!!renew} onClose={() => setRenew(null)} cred={renew} />}
    </div>
  );
}
