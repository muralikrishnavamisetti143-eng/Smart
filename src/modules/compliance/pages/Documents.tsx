import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { Download, FileText, Lock, Upload } from 'lucide-react';
import { Button, Card, DataTable, EmptyState, FilterBar, PageHeader, SearchInput, Select, type Column } from '@/components/ui';
import { Can } from '@/auth/guards';
import { usePermissions } from '@/auth/store';
import { toOptions, useDepartments } from '@/api/lookups';
import { apiErrorMessage } from '@/lib/http';
import { downloadText, formatDate, toCsv } from '@/lib/utils';
import { useDocument, useDocumentTypes, useDocuments } from '../api';
import type { ComplianceDocument } from '../types';
import { DocumentDetailView, UploadDocumentModal, VerifyDocumentActions } from '../components/documents';
import { DocStatusBadge, ExpiryText, SealedBadge } from '../components/status';

const STATUS_OPTS = [
  { value: 'pending_verification', label: 'Pending verification' },
  { value: 'verified', label: 'Verified' },
  { value: 'active', label: 'Active (issued/signed)' },
  { value: 'rejected', label: 'Rejected' },
  { value: 'expired', label: 'Expired' },
];
const EXPIRY_OPTS = [
  { value: '30', label: 'Expiring ≤ 30 days' },
  { value: '60', label: 'Expiring ≤ 60 days' },
  { value: '90', label: 'Expiring ≤ 90 days' },
  { value: 'expired', label: 'Already expired' },
];

export function DocumentLibraryPage() {
  const nav = useNavigate();
  const { can } = usePermissions();
  const [q, setQ] = useState('');
  const [type, setType] = useState('');
  const [status, setStatus] = useState('');
  const [expiry, setExpiry] = useState('');
  const [department, setDepartment] = useState('');
  const [page, setPage] = useState(1);
  const [upload, setUpload] = useState(false);
  const types = useDocumentTypes();
  const depts = useDepartments();
  const params = { q, type, status, expiry, department, page, page_size: 20 };
  const list = useDocuments(params);
  const reset = (fn: (v: string) => void) => (v: string) => {
    fn(v);
    setPage(1);
  };

  const columns: Column<ComplianceDocument>[] = [
    {
      key: 'title',
      header: 'Document',
      cell: (d) => (
        <div className="min-w-0">
          <p className="flex items-center gap-1.5 font-medium text-ink">
            {d.locked ? <Lock className="h-3.5 w-3.5 text-ink-muted" aria-label="Restricted" /> : <FileText className="h-3.5 w-3.5 text-brand-600" aria-hidden />}
            <span className="truncate">{d.title}</span>
          </p>
          <p className="text-xs text-ink-muted">{d.type_name}</p>
        </div>
      ),
    },
    { key: 'owner', header: 'Employee', cell: (d) => <div><p className="text-ink">{d.owner?.name}</p><p className="text-xs text-ink-muted">{d.owner?.department}</p></div> },
    { key: 'status', header: 'Status', cell: (d) => <div className="flex flex-wrap gap-1"><DocStatusBadge status={d.status} />{d.sealed && <SealedBadge />}</div> },
    { key: 'expiry', header: 'Expiry', cell: (d) => <ExpiryText date={d.expiry_date} days={d.days_to_expiry} /> },
    { key: 'v', header: 'Ver.', cell: (d) => `v${d.current_version_no}`, align: 'center' },
    { key: 'up', header: 'Uploaded', cell: (d) => formatDate(d.uploaded_at) },
    { key: 'a', header: '', cell: (d) => <div onClick={(e) => e.stopPropagation()}><VerifyDocumentActions doc={d} /></div> },
  ];

  const exportCsv = () => {
    const rows = (list.data?.items ?? []).map((d) => ({ title: d.title, type: d.type_name, employee: d.owner?.name ?? '', code: d.owner?.employee_code ?? '', status: d.status, expiry: d.expiry_date ?? '', version: d.current_version_no }));
    downloadText('documents.csv', toCsv(rows, [{ key: 'title', label: 'Title' }, { key: 'type', label: 'Type' }, { key: 'employee', label: 'Employee' }, { key: 'code', label: 'Code' }, { key: 'status', label: 'Status' }, { key: 'expiry', label: 'Expiry' }, { key: 'version', label: 'Version' }]));
  };

  return (
    <div>
      <PageHeader
        title="Document library"
        subtitle="Versioned, access-controlled employee documents. Sensitive documents need an additional grant; every view and download is audited."
        actions={
          <>
            <Button variant="outline" icon={<Download className="h-4 w-4" />} onClick={exportCsv} disabled={!list.data?.items.length} title={can('employee.export') || can('documents.manage') ? 'Export this page (metadata only)' : 'You need export rights'}>
              Export CSV
            </Button>
            <Can permission="documents.manage">
              <Button icon={<Upload className="h-4 w-4" />} onClick={() => setUpload(true)}>
                Upload
              </Button>
            </Can>
          </>
        }
      />
      <FilterBar>
        <SearchInput value={q} onChange={reset(setQ)} placeholder="Search title, employee, code…" className="min-w-[240px] flex-1" />
        <Select aria-label="Type" value={type} onChange={(e) => reset(setType)(e.target.value)} options={(types.data ?? []).map((t) => ({ value: t.id, label: t.name }))} placeholder="All types" />
        <Select aria-label="Status" value={status} onChange={(e) => reset(setStatus)(e.target.value)} options={STATUS_OPTS} placeholder="Any status" />
        <Select aria-label="Expiry" value={expiry} onChange={(e) => reset(setExpiry)(e.target.value)} options={EXPIRY_OPTS} placeholder="Any expiry" />
        <Select aria-label="Department" value={department} onChange={(e) => reset(setDepartment)(e.target.value)} options={toOptions(depts.data)} placeholder="All departments" />
      </FilterBar>
      <DataTable
        columns={columns}
        rows={list.data?.items}
        rowKey={(d) => d.id}
        loading={list.isLoading}
        error={list.error ? apiErrorMessage(list.error) : null}
        onRetry={() => list.refetch()}
        onRowClick={(d) => nav(`/compliance/documents/${d.id}`)}
        page={page}
        pageSize={20}
        total={list.data?.total}
        onPageChange={setPage}
        empty={<EmptyState title="No documents match" description="Try clearing filters." action={<Button variant="outline" onClick={() => { setQ(''); setType(''); setStatus(''); setExpiry(''); setDepartment(''); }}>Clear filters</Button>} />}
      />
      <UploadDocumentModal open={upload} onClose={() => setUpload(false)} />
    </div>
  );
}

export function DocumentDetailPage() {
  const { id } = useParams();
  const q = useDocument(id);
  return (
    <div>
      <PageHeader
        title={q.data?.title ?? 'Document'}
        subtitle={q.data ? `${q.data.type_name} · ${q.data.owner?.name ?? ''}` : undefined}
        breadcrumbs={
          <>
            <Link to="/compliance/documents" className="hover:underline">
              Documents
            </Link>{' '}
            / Detail
          </>
        }
        actions={q.data?.owner ? <Link to={`/compliance/employees/${q.data.owner_employee_id}/credentials`} className="text-sm font-medium text-brand-700 hover:underline">Employee compliance →</Link> : undefined}
      />
      <Card>
        <DocumentDetailView doc={q.data} loading={q.isLoading} error={q.error ? apiErrorMessage(q.error) : null} onRetry={() => q.refetch()} />
      </Card>
    </div>
  );
}
