import { useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Plus } from 'lucide-react';
import { Alert, Badge, Button, DataTable, EmptyState, Field, FilterBar, FormGrid, Modal, PageHeader, SearchInput, Select, type Column } from '@/components/ui';
import { Can } from '@/auth/guards';
import { usePermissions } from '@/auth/store';
import { useFacilities, toOptions } from '@/api/lookups';
import { apiErrorCode, apiErrorMessage } from '@/lib/http';
import { formatDate } from '@/lib/utils';
import { useCreateRun, useRuns } from '../api';
import { Money, PayStatus, periodOptions } from '../components/common';
import type { PayrollRun } from '../types';

const STATUS = ['draft', 'computing', 'compute_failed', 'review', 'approved', 'locked', 'disbursed'].map((s) => ({ value: s, label: s.replace('_', ' ').replace(/\b\w/g, (c) => c.toUpperCase()) }));
const TYPES = [
  { value: 'regular', label: 'Regular' },
  { value: 'arrears', label: 'Arrears / correction' },
  { value: 'off_cycle', label: 'Off-cycle' },
];

export default function RunsList() {
  const [sp, setSp] = useSearchParams();
  const nav = useNavigate();
  const { can } = usePermissions();
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState('');
  const [type, setType] = useState('');
  const [q, setQ] = useState('');
  const runs = useRuns({ page, page_size: 20, status: status || undefined, run_type: type || undefined, q: q || undefined });
  const creating = sp.get('new') === '1' && can('payroll.run');

  const cols: Column<PayrollRun>[] = [
    { key: 'run', header: 'Run', cell: (r) => <div><p className="font-medium text-ink">{r.run_no}</p><p className="text-xs text-ink-muted">{r.facility_scope_name}</p></div> },
    { key: 'period', header: 'Period', cell: (r) => r.period_label },
    { key: 'type', header: 'Type', cell: (r) => (r.run_type === 'regular' ? 'Regular' : <Badge tone="purple">{r.run_type === 'arrears' ? `Arrears of ${r.corrects_run_no}` : `Off-cycle (${r.corrects_run_no})`}</Badge>) },
    { key: 'status', header: 'Status', cell: (r) => <PayStatus status={r.status} /> },
    { key: 'hc', header: 'Employees', align: 'right', cell: (r) => r.totals?.headcount ?? '—' },
    { key: 'net', header: 'Net pay', align: 'right', cell: (r) => (r.totals ? <Money value={r.totals.net} /> : '—') },
    { key: 'ex', header: 'Exceptions', align: 'center', cell: (r) => (r.exceptions_open ? <Badge tone="red">{r.exceptions_open} open</Badge> : <span className="text-ink-muted">—</span>) },
    { key: 'maker', header: 'Maker / checker', cell: (r) => <div className="text-xs"><p>{r.maker?.name ?? '—'}</p><p className="text-ink-muted">{r.checker ? `✓ ${r.checker.name}` : 'Not approved'}</p></div> },
    { key: 'created', header: 'Created', cell: (r) => formatDate(r.created_at) },
  ];

  return (
    <div>
      <PageHeader
        title="Payroll runs"
        subtitle="Create → compute → review → approve → lock → outputs → disburse. Locked runs are immutable; corrections are new runs."
        actions={
          <Can permission="payroll.run">
            <Button icon={<Plus className="h-4 w-4" />} onClick={() => setSp({ new: '1' })}>
              New run
            </Button>
          </Can>
        }
      />
      <FilterBar>
        <SearchInput value={q} onChange={(v) => { setQ(v); setPage(1); }} placeholder="Search run no. or period" className="w-64" />
        <Select options={STATUS} placeholder="All statuses" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }} className="w-44" aria-label="Status" />
        <Select options={TYPES} placeholder="All types" value={type} onChange={(e) => { setType(e.target.value); setPage(1); }} className="w-48" aria-label="Run type" />
      </FilterBar>
      <DataTable
        columns={cols}
        rows={runs.data?.items}
        rowKey={(r) => r.id}
        loading={runs.isLoading}
        error={runs.error ? apiErrorMessage(runs.error) : null}
        onRetry={runs.refetch}
        onRowClick={(r) => nav(`/payroll/runs/${r.id}`)}
        page={page}
        pageSize={20}
        total={runs.data?.total}
        onPageChange={setPage}
        empty={<EmptyState title="No runs match" description="Create a run for a pay period to begin." action={can('payroll.run') ? <Button onClick={() => setSp({ new: '1' })}>New run</Button> : undefined} />}
      />
      <CreateRunModal open={creating} onClose={() => setSp({})} onCreated={(id) => nav(`/payroll/runs/${id}`)} />
    </div>
  );
}

function CreateRunModal({ open, onClose, onCreated }: { open: boolean; onClose: () => void; onCreated: (id: string) => void }) {
  const fac = useFacilities();
  const periods = periodOptions(4);
  const [period, setPeriod] = useState(periods[0]!.value);
  const [scope, setScope] = useState('all');
  const create = useCreateRun();
  const err = create.error;
  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Create payroll run"
      description="Creating a run locks the attendance & leave input snapshot for the period. Later changes flow as arrears."
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button loading={create.isPending} onClick={() => create.mutate({ period, facility_scope: scope }, { onSuccess: (r) => onCreated(r.id) })}>
            Create & lock inputs
          </Button>
        </>
      }
    >
      <FormGrid>
        <Field label="Pay period" required>
          <Select options={periods} value={period} onChange={(e) => setPeriod(e.target.value)} />
        </Field>
        <Field label="Facility scope" required hint="One run per period + scope + type.">
          <Select options={[{ value: 'all', label: 'All facilities' }, ...toOptions(fac.data)]} value={scope} onChange={(e) => setScope(e.target.value)} />
        </Field>
      </FormGrid>
      {err && apiErrorCode(err) === 'DUPLICATE_RUN' && (
        <Alert tone="amber" className="mt-4" title="A run already exists for this period">
          {apiErrorMessage(err)}
        </Alert>
      )}
      {err && apiErrorCode(err) === 'MISSING_STATUTORY_CONFIG' && (
        <Alert tone="red" className="mt-4" title="Statutory configuration missing">
          {apiErrorMessage(err)}
        </Alert>
      )}
    </Modal>
  );
}
