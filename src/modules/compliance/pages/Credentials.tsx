import { useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { Download, FileText, ShieldCheck } from 'lucide-react';
import { Avatar, Badge, Button, Card, DataTable, EmptyState, ErrorState, FilterBar, PageHeader, SearchInput, Select, Skeleton, Tabs, type Column } from '@/components/ui';
import { usePermissions } from '@/auth/store';
import { toOptions, useDepartments } from '@/api/lookups';
import { apiErrorMessage } from '@/lib/http';
import { downloadText, formatDateTime, toCsv } from '@/lib/utils';
import { useCredentialTypes, useCredentials, useEmployeeCredentials, useVerificationQueue } from '../api';
import type { Credential } from '../types';
import { EmployeeCredentialsPanel, EmployeeDocumentsPanel } from '../components/EmployeePanels';
import { VerifyCredentialModal } from '../components/credentials';
import { VerifyDocumentActions } from '../components/documents';
import { CredentialStatusBadge, DocStatusBadge, ExpiryText } from '../components/status';

const STATUS_OPTS = [
  { value: 'active', label: 'Valid' },
  { value: 'expiring', label: 'Expiring (≤ 60d)' },
  { value: 'expired', label: 'Expired — in grace' },
  { value: 'restricted', label: 'Expired — restricted' },
  { value: 'captured', label: 'Pending verification' },
  { value: 'rejected', label: 'Rejected' },
];

export function CredentialRegistryPage() {
  const nav = useNavigate();
  const [sp, setSp] = useSearchParams();
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const types = useCredentialTypes();
  const depts = useDepartments();
  const status = sp.get('status') ?? '';
  const type = sp.get('type') ?? '';
  const department = sp.get('department') ?? '';
  const within = sp.get('expiring_within') ?? '';
  const set = (k: string, v: string) => {
    const n = new URLSearchParams(sp);
    if (v) n.set(k, v);
    else n.delete(k);
    setSp(n, { replace: true });
    setPage(1);
  };
  const list = useCredentials({ q, status, type, department, expiring_within: within, page, page_size: 25 });

  const columns: Column<Credential>[] = [
    { key: 'emp', header: 'Employee', cell: (r) => <div className="flex items-center gap-2"><Avatar name={r.employee?.name} size="sm" /><div><p className="font-medium text-ink">{r.employee?.name}</p><p className="text-xs text-ink-muted">{r.employee?.designation} · {r.employee?.department}</p></div></div> },
    { key: 'type', header: 'Credential', cell: (r) => <div><p className="text-ink">{r.cred_type_label}</p><p className="text-xs text-ink-muted">{r.number}</p></div> },
    { key: 'exp', header: 'Valid through', cell: (r) => <ExpiryText date={r.expiry_date} days={r.days_to_expiry} /> },
    { key: 'st', header: 'Status', cell: (r) => <div className="flex flex-wrap gap-1"><CredentialStatusBadge status={r.status} />{r.pending_renewal && <Badge tone="blue">Renewal pending</Badge>}</div> },
    { key: 'blk', header: 'Blocking', cell: (r) => (r.blocking ? <Badge tone="red">Yes</Badge> : <span className="text-ink-muted">No</span>), align: 'center' },
  ];

  const exportCsv = () => {
    const rows = (list.data?.items ?? []).map((r) => ({ employee: r.employee?.name ?? '', code: r.employee?.employee_code ?? '', department: r.employee?.department ?? '', credential: r.cred_type_label, number: r.number, expiry: r.expiry_date, status: r.status, blocking: r.blocking ? 'yes' : 'no' }));
    downloadText('credential-register.csv', toCsv(rows, [{ key: 'employee', label: 'Employee' }, { key: 'code', label: 'Code' }, { key: 'department', label: 'Department' }, { key: 'credential', label: 'Credential' }, { key: 'number', label: 'Number' }, { key: 'expiry', label: 'Valid through' }, { key: 'status', label: 'Status' }, { key: 'blocking', label: 'Blocking' }]));
  };

  return (
    <div>
      <PageHeader
        title="Credential registry"
        subtitle="Licences, registrations and mandatory certifications. Status is derived by the compliance engine — an expired credential is never shown as valid."
        actions={
          <Button variant="outline" icon={<Download className="h-4 w-4" />} onClick={exportCsv} disabled={!list.data?.items.length}>
            Export CSV
          </Button>
        }
      />
      <FilterBar>
        <SearchInput value={q} onChange={(v) => (setQ(v), setPage(1))} placeholder="Search employee, number…" className="min-w-[220px] flex-1" />
        <Select aria-label="Status" value={status} onChange={(e) => set('status', e.target.value)} options={STATUS_OPTS} placeholder="Any status" />
        <Select aria-label="Credential type" value={type} onChange={(e) => set('type', e.target.value)} options={(types.data ?? []).map((t) => ({ value: t.key, label: t.label }))} placeholder="All types" />
        <Select aria-label="Department" value={department} onChange={(e) => set('department', e.target.value)} options={toOptions(depts.data)} placeholder="All departments" />
        <Select aria-label="Expiry window" value={within} onChange={(e) => set('expiring_within', e.target.value)} options={[{ value: '30', label: 'Expiring ≤ 30 days' }, { value: '60', label: 'Expiring ≤ 60 days' }, { value: '90', label: 'Expiring ≤ 90 days' }]} placeholder="Any expiry" />
      </FilterBar>
      <DataTable
        columns={columns}
        rows={list.data?.items}
        rowKey={(r) => r.id}
        loading={list.isLoading}
        error={list.error ? apiErrorMessage(list.error) : null}
        onRetry={() => list.refetch()}
        onRowClick={(r) => nav(`/compliance/employees/${r.employee_id}/credentials`)}
        page={page}
        pageSize={25}
        total={list.data?.total}
        onPageChange={setPage}
        empty={<EmptyState title="No credentials match these filters" action={<Button variant="outline" onClick={() => (setSp({}), setQ(''))}>Clear filters</Button>} />}
      />
    </div>
  );
}

/** Per-employee credential wallet + documents (officer view). */
export function CredentialWalletPage() {
  const { id = '' } = useParams();
  const [tab, setTab] = useState('credentials');
  const { can } = usePermissions();
  const emp = useEmployeeCredentials(id).data?.employee;
  return (
    <div>
      <PageHeader
        title={emp ? emp.name : 'Employee compliance'}
        subtitle={emp ? `${emp.employee_code} · ${emp.designation ?? ''} · ${emp.department ?? ''}` : id}
        breadcrumbs={
          <>
            <Link to="/compliance/credentials" className="hover:underline">
              Credentials
            </Link>{' '}
            / Wallet
          </>
        }
      />
      <Tabs
        className="mb-4"
        value={tab}
        onChange={setTab}
        tabs={[
          { key: 'credentials', label: 'Credential wallet' },
          { key: 'documents', label: 'Documents', hidden: !can(['documents.view', 'compliance.view']) },
        ]}
      />
      {tab === 'credentials' ? <EmployeeCredentialsPanel employeeId={id} /> : <EmployeeDocumentsPanel employeeId={id} />}
    </div>
  );
}

export function VerificationQueuePage() {
  const q = useVerificationQueue();
  const [tab, setTab] = useState('credentials');
  const [verify, setVerify] = useState<Credential | null>(null);
  const nav = useNavigate();
  return (
    <div>
      <PageHeader title="Verification queue" subtitle="Credentials and documents awaiting review. Separation of duties: you cannot verify items you submitted or that belong to you." />
      <Tabs
        className="mb-4"
        value={tab}
        onChange={setTab}
        tabs={[
          { key: 'credentials', label: 'Credentials', count: q.data?.credentials.length },
          { key: 'documents', label: 'Documents', count: q.data?.documents.length },
        ]}
      />
      {q.isLoading ? (
        <Skeleton className="h-64" />
      ) : q.error ? (
        <Card>
          <ErrorState message={apiErrorMessage(q.error)} onRetry={() => q.refetch()} />
        </Card>
      ) : tab === 'credentials' ? (
        <DataTable
          rows={q.data!.credentials}
          rowKey={(r) => r.id}
          empty={<EmptyState icon={ShieldCheck} title="Queue is clear" description="No credentials are waiting for verification." />}
          columns={[
            { key: 'emp', header: 'Employee', cell: (r) => <Link className="font-medium text-ink hover:underline" to={`/compliance/employees/${r.employee_id}/credentials`}>{r.employee?.name}</Link> },
            { key: 'type', header: 'Credential', cell: (r) => <div><p>{r.cred_type_label}</p><p className="text-xs text-ink-muted">{r.pending_renewal?.number ?? r.number}</p></div> },
            {
              key: 'what',
              header: 'Pending',
              cell: (r) =>
                r.pending_renewal ? <Badge tone="blue">Renewal</Badge> : r.verification_status === 'pending' ? <Badge tone="amber">New capture</Badge> : <Badge tone="teal">Primary-source confirmation</Badge>,
            },
            { key: 'sub', header: 'Submitted', cell: (r) => <div><p>{r.pending_renewal?.submitted_by_name ?? r.submitted_by_name}</p><p className="text-xs text-ink-muted">{formatDateTime(r.pending_renewal?.submitted_at ?? r.submitted_at)}</p></div> },
            { key: 'exp', header: 'Valid through', cell: (r) => <ExpiryText date={r.pending_renewal?.expiry_date ?? r.expiry_date} days={r.days_to_expiry} /> },
            { key: 'st', header: 'Current', cell: (r) => <CredentialStatusBadge status={r.status} /> },
            {
              key: 'act',
              header: '',
              cell: (r) =>
                r.can_verify ? (
                  <Button size="sm" onClick={() => setVerify(r)}>
                    Review
                  </Button>
                ) : (
                  <span className="text-xs text-ink-muted" title="You submitted this item or it is your own credential">Not yours to verify</span>
                ),
            },
          ]}
        />
      ) : (
        <DataTable
          rows={q.data!.documents}
          rowKey={(r) => r.id}
          onRowClick={(r) => nav(`/compliance/documents/${r.id}`)}
          empty={<EmptyState icon={FileText} title="Queue is clear" description="No documents are waiting for verification." />}
          columns={[
            { key: 'doc', header: 'Document', cell: (r) => <div><p className="font-medium text-ink">{r.title}</p><p className="text-xs text-ink-muted">{r.type_name}</p></div> },
            { key: 'emp', header: 'Employee', cell: (r) => r.owner?.name },
            { key: 'up', header: 'Uploaded', cell: (r) => <div><p>{r.uploaded_by_name}</p><p className="text-xs text-ink-muted">{formatDateTime(r.uploaded_at)}</p></div> },
            { key: 'st', header: 'Status', cell: (r) => <DocStatusBadge status={r.status} /> },
            { key: 'act', header: '', cell: (r) => <div onClick={(e) => e.stopPropagation()}><VerifyDocumentActions doc={r} /></div> },
          ]}
        />
      )}
      {verify && <VerifyCredentialModal open={!!verify} onClose={() => setVerify(null)} cred={verify} />}
    </div>
  );
}
