import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { FileText, Landmark, Plus, UserCheck } from 'lucide-react';
import { Alert, Badge, Button, Card, CardHeader, ConfirmDialog, DataTable, DescriptionList, EmptyState, Field, FilterBar, Masked, Modal, PageHeader, SearchInput, Select, Tabs, type Column } from '@/components/ui';
import { usePermissions } from '@/auth/store';
import { employeeOptions, useEmployeeOptions } from '@/api/lookups';
import { apiErrorMessage } from '@/lib/http';
import { formatDate, formatDateTime } from '@/lib/utils';
import { useBankAccounts, useBankChange, useBankChangeFor, useBankDecision, useBankRequests, useMyBank } from '../api';
import { BankChangeForm } from '../components/BankForm';
import { EmployeeCell, PayStatus, QueryState } from '../components/common';
import type { BankChangeRequest } from '../types';

/* ---------------- Self-service ---------------- */

export function MyBankDetails() {
  const q = useMyBank();
  const change = useBankChange();
  const [editing, setEditing] = useState(false);
  const pending = q.data?.requests.find((r) => r.status === 'pending_verification');
  return (
    <div>
      <PageHeader
        title="Bank details"
        subtitle="Salary and reimbursements are credited to your verified account."
        actions={
          !editing && !pending ? (
            <Button icon={<Plus className="h-4 w-4" />} onClick={() => setEditing(true)}>
              Request change
            </Button>
          ) : undefined
        }
      />
      <QueryState isLoading={q.isLoading} error={q.error} onRetry={q.refetch}>
        {q.data && (
          <div className="space-y-6">
            <Card>
              <CardHeader title="Current account" actions={q.data.current ? <PayStatus status={q.data.current.verification_status} /> : undefined} />
              {q.data.current ? (
                <DescriptionList
                  cols={3}
                  items={[
                    { label: 'Account holder', value: q.data.current.account_holder_name },
                    { label: 'Bank', value: q.data.current.bank_name },
                    { label: 'Account number', value: <Masked value={q.data.current.account_number_masked} /> },
                    { label: 'IFSC', value: <span className="font-mono">{q.data.current.ifsc}</span> },
                    { label: 'Type', value: <span className="capitalize">{q.data.current.account_type}</span> },
                    { label: 'Verified', value: q.data.current.verified_at ? `${q.data.current.verified_by_name} · ${formatDate(q.data.current.verified_at)}` : '—' },
                  ]}
                />
              ) : (
                <EmptyState icon={Landmark} title="No bank account on file" description="Add your salary account so payroll can credit you." action={!pending ? <Button onClick={() => setEditing(true)}>Add bank details</Button> : undefined} />
              )}
            </Card>
            {pending && (
              <Alert tone="amber" title={`Change ${pending.request_no} pending verification`}>
                New account <Masked value={pending.account_number_masked} /> at {pending.bank_name} — submitted {formatDateTime(pending.requested_at)}.
              </Alert>
            )}
            {editing && (
              <Card>
                <CardHeader title="Request a bank change" />
                <BankChangeForm submitLabel="Submit for verification" loading={change.isPending} onCancel={() => setEditing(false)} onSubmit={(b, onError) => change.mutate(b, { onSuccess: () => setEditing(false), onError })} />
              </Card>
            )}
            <div>
              <h3 className="mb-2 text-sm font-semibold text-ink">Change history</h3>
              <DataTable
                dense
                columns={[
                  { key: 'no', header: 'Request', cell: (r: BankChangeRequest) => r.request_no },
                  { key: 'acct', header: 'Account', cell: (r) => <Masked value={r.account_number_masked} /> },
                  { key: 'bank', header: 'Bank', cell: (r) => r.bank_name },
                  { key: 'at', header: 'Requested', cell: (r) => formatDateTime(r.requested_at) },
                  { key: 'st', header: 'Status', cell: (r) => <PayStatus status={r.status} /> },
                  { key: 'reason', header: 'Note', cell: (r) => r.reason ?? (r.verified_by_name ? `By ${r.verified_by_name}` : '—') },
                ]}
                rows={q.data.requests}
                rowKey={(r) => r.id}
                empty={<EmptyState title="No change requests" />}
              />
            </div>
          </div>
        )}
      </QueryState>
    </div>
  );
}

/* ---------------- Finance verification ---------------- */

export function BankVerificationPage() {
  const { can } = usePermissions();
  const [sp, setSp] = useSearchParams();
  const tab = sp.get('tab') ?? 'pending';
  const employee = sp.get('employee') ?? undefined;
  const [creating, setCreating] = useState(false);
  return (
    <div>
      <PageHeader
        title="Bank verification"
        subtitle="Verify employee bank changes against proof before they are used for salary. Account numbers are always masked; requester cannot verify their own change."
        actions={
          can('payroll.bank.verify') ? (
            <Button variant="outline" icon={<Plus className="h-4 w-4" />} onClick={() => setCreating(true)}>
              Record on behalf of employee
            </Button>
          ) : undefined
        }
      />
      <Tabs
        className="mb-4"
        value={tab}
        onChange={(t) => setSp({ tab: t }, { replace: true })}
        tabs={[
          { key: 'pending', label: 'Pending verification' },
          { key: 'all', label: 'All requests' },
          { key: 'accounts', label: 'Employee accounts' },
        ]}
      />
      {employee && (
        <Alert tone="blue" className="mb-4">
          Filtered to one employee (from a payroll exception).{' '}
          <button className="font-medium underline" onClick={() => setSp({ tab })}>
            Clear filter
          </button>
        </Alert>
      )}
      {tab === 'accounts' ? <AccountsTab /> : <RequestsTab status={tab === 'pending' ? 'pending_verification' : undefined} employee={employee} />}
      {creating && <OnBehalfModal onClose={() => setCreating(false)} />}
    </div>
  );
}

function RequestsTab({ status, employee }: { status?: string; employee?: string }) {
  const { can, user } = usePermissions();
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const list = useBankRequests({ status, employee_id: employee, q: q || undefined, page, page_size: 20 });
  const decide = useBankDecision();
  const [dlg, setDlg] = useState<{ r: BankChangeRequest; action: 'verify' | 'reject' } | null>(null);
  const blocked = (r: BankChangeRequest) => (r.employee.id === user?.employee_id ? 'This is your own account.' : r.requested_by_id === user?.employee_id ? 'You recorded this request — another verifier must verify it.' : null);
  const cols: Column<BankChangeRequest>[] = [
    { key: 'no', header: 'Request', cell: (r) => <div><p className="font-medium text-ink">{r.request_no}</p><p className="text-xs text-ink-muted">{formatDateTime(r.requested_at)}</p></div> },
    { key: 'emp', header: 'Employee', cell: (r) => <EmployeeCell employee={r.employee} /> },
    { key: 'new', header: 'New account', cell: (r) => <div className="text-xs"><p>{r.bank_name} · <span className="font-mono">{r.ifsc}</span></p><Masked value={r.account_number_masked} /></div> },
    { key: 'cur', header: 'Current', cell: (r) => (r.current_masked ? <Masked value={r.current_masked} /> : <Badge tone="red">None</Badge>) },
    { key: 'name', header: 'Holder name', cell: (r) => <div className="text-xs"><p>{r.account_holder_name}</p>{r.name_match ? <Badge tone="green">Matches record</Badge> : <Badge tone="amber">Check name</Badge>}</div> },
    { key: 'proof', header: 'Proof', cell: (r) => (r.proof ? <span className="inline-flex items-center gap-1 text-xs"><FileText className="h-3.5 w-3.5" /> {r.proof.name}</span> : '—') },
    { key: 'by', header: 'Requested by', cell: (r) => <span className="text-xs">{r.requested_by_name}</span> },
    { key: 'st', header: 'Status', cell: (r) => <PayStatus status={r.status} /> },
    {
      key: 'act',
      header: '',
      cell: (r) =>
        r.status === 'pending_verification' && can('payroll.bank.verify') ? (
          <div className="flex gap-1" title={blocked(r) ?? undefined}>
            <Button size="sm" variant="success" icon={<UserCheck className="h-3.5 w-3.5" />} disabled={!!blocked(r)} onClick={() => setDlg({ r, action: 'verify' })}>
              Verify
            </Button>
            <Button size="sm" variant="ghost" disabled={!!blocked(r)} onClick={() => setDlg({ r, action: 'reject' })}>
              Reject
            </Button>
          </div>
        ) : r.verified_by_name ? (
          <span className="text-xs text-ink-muted">{r.verified_by_name}</span>
        ) : null,
    },
  ];
  return (
    <>
      <FilterBar>
        <SearchInput value={q} onChange={(v) => { setQ(v); setPage(1); }} placeholder="Search request or employee" className="w-64" />
      </FilterBar>
      <DataTable columns={cols} rows={list.data?.items} rowKey={(r) => r.id} loading={list.isLoading} error={list.error ? apiErrorMessage(list.error) : null} onRetry={list.refetch} page={page} pageSize={20} total={list.data?.total} onPageChange={setPage} empty={<EmptyState title="Nothing to verify" />} />
      <ConfirmDialog
        open={dlg?.action === 'verify'}
        onClose={() => setDlg(null)}
        tone="success"
        title={`Verify ${dlg?.r.request_no}?`}
        confirmLabel="Verify account"
        loading={decide.isPending}
        message={
          dlg && (
            <div className="space-y-2">
              <p>
                Confirm the proof matches: <strong>{dlg.r.account_holder_name}</strong>, {dlg.r.bank_name}, IFSC {dlg.r.ifsc}, account <Masked value={dlg.r.account_number_masked} />.
              </p>
              {!dlg.r.name_match && <Alert tone="amber">Holder name differs from the employee record — check the proof carefully.</Alert>}
              <p className="text-xs text-ink-muted">Used for salary from the next run. Recorded in the audit trail.</p>
            </div>
          )
        }
        onConfirm={() => dlg && decide.mutate({ id: dlg.r.id, action: 'verify' }, { onSuccess: () => setDlg(null) })}
      />
      <ConfirmDialog open={dlg?.action === 'reject'} onClose={() => setDlg(null)} tone="danger" requireReason title={`Reject ${dlg?.r.request_no}`} confirmLabel="Reject" loading={decide.isPending} onConfirm={(reason) => dlg && decide.mutate({ id: dlg.r.id, action: 'reject', reason }, { onSuccess: () => setDlg(null) })} />
    </>
  );
}

function AccountsTab() {
  const [q, setQ] = useState('');
  const [status, setStatus] = useState('');
  const [page, setPage] = useState(1);
  const list = useBankAccounts({ q: q || undefined, status: status || undefined, page, page_size: 20 });
  type Row = NonNullable<typeof list.data>['items'][number];
  const cols: Column<Row>[] = [
    { key: 'emp', header: 'Employee', cell: (r) => <EmployeeCell employee={r.employee} /> },
    { key: 'bank', header: 'Bank', cell: (r) => r.bank_name ?? '—' },
    { key: 'ifsc', header: 'IFSC', cell: (r) => <span className="font-mono text-xs">{r.ifsc ?? '—'}</span> },
    { key: 'acct', header: 'Account', cell: (r) => (r.account_number_masked ? <Masked value={r.account_number_masked} /> : '—') },
    { key: 'st', header: 'Status', cell: (r) => <PayStatus status={r.verification_status} /> },
    { key: 'at', header: 'Verified', cell: (r) => formatDate(r.verified_at) },
  ];
  return (
    <>
      <FilterBar>
        <SearchInput value={q} onChange={(v) => { setQ(v); setPage(1); }} placeholder="Search employee" className="w-64" />
        <Select placeholder="All statuses" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }} options={[{ value: 'verified', label: 'Verified' }, { value: 'pending_verification', label: 'Pending' }, { value: 'missing', label: 'Missing' }]} className="w-44" aria-label="Status" />
      </FilterBar>
      <DataTable dense columns={cols} rows={list.data?.items} rowKey={(r) => r.employee.id} loading={list.isLoading} error={list.error ? apiErrorMessage(list.error) : null} onRetry={list.refetch} page={page} pageSize={20} total={list.data?.total} onPageChange={setPage} empty={<EmptyState title="No employees match" />} />
    </>
  );
}

function OnBehalfModal({ onClose }: { onClose: () => void }) {
  const [search, setSearch] = useState('');
  const emps = useEmployeeOptions({ q: search || undefined });
  const [empId, setEmpId] = useState('');
  const create = useBankChangeFor();
  return (
    <Modal open onClose={onClose} size="lg" title="Record bank change on behalf of employee" description="For staff without portal access. Another verifier must verify it (maker-checker).">
      <div className="space-y-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Find employee">
            <SearchInput value={search} onChange={setSearch} placeholder="Name or code" />
          </Field>
          <Field label="Employee" required>
            <Select placeholder="Select" value={empId} onChange={(e) => setEmpId(e.target.value)} options={employeeOptions(emps.data)} />
          </Field>
        </div>
        {empId ? <BankChangeForm submitLabel="Record request" loading={create.isPending} onCancel={onClose} onSubmit={(b, onError) => create.mutate({ ...b, employee_id: empId }, { onSuccess: onClose, onError })} /> : <p className="text-sm text-ink-muted">Select the employee first.</p>}
      </div>
    </Modal>
  );
}
