import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ExternalLink, Plus } from 'lucide-react';
import { Badge, Button, DataTable, EmptyState, FilterBar, PageHeader, SearchInput, type Column } from '@/components/ui';
import { Can } from '@/auth/guards';
import { apiErrorMessage } from '@/lib/http';
import { formatDateTime } from '@/lib/utils';
import { usePayrollSummary, type SummaryRow } from '../batches';
import { Money } from '../components/common';

const STAGE: Record<SummaryRow['stage'], { label: string; tone: 'gray' | 'blue' | 'green' | 'amber' }> = {
  draft: { label: 'Draft', tone: 'gray' },
  in_review: { label: 'In progress', tone: 'blue' },
  submitted: { label: 'Submitted', tone: 'amber' },
  approved: { label: 'Approved', tone: 'green' },
  locked: { label: 'Locked', tone: 'green' },
  disbursed: { label: 'Paid', tone: 'green' },
  cancelled: { label: 'Cancelled', tone: 'gray' },
};

/** Payroll summary: every batch payroll with its totals, newest first. */
export default function PayrollSummaryPage() {
  const nav = useNavigate();
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const list = usePayrollSummary({ q: q || undefined, page });
  const cols: Column<SummaryRow>[] = [
    {
      key: 'batch',
      header: 'Batch name',
      cell: (r) => (
        <span className="inline-flex items-center gap-1.5 font-medium text-brand-700">
          {r.batch_name} <ExternalLink className="h-3.5 w-3.5" aria-hidden />
        </span>
      ),
    },
    { key: 'period', header: 'Pay period', cell: (r) => r.period_label },
    { key: 'type', header: 'Payroll type', cell: () => 'Monthly' },
    { key: 'date', header: 'Run date', cell: (r) => formatDateTime(r.created_at) },
    { key: 'status', header: 'Status', cell: (r) => <Badge tone={STAGE[r.stage]?.tone ?? 'gray'}>{STAGE[r.stage]?.label ?? r.stage}</Badge> },
    { key: 'emp', header: 'Employees', align: 'right', cell: (r) => r.totals_ui?.headcount ?? 0 },
    { key: 'tax', header: 'Income tax total', align: 'right', cell: (r) => <Money value={r.totals_ui?.tds ?? '0'} /> },
    { key: 'gross', header: 'Gross total', align: 'right', cell: (r) => <Money value={r.totals_ui?.gross ?? '0'} /> },
    { key: 'lop', header: 'LOP total', align: 'right', cell: (r) => <Money value={r.totals_ui?.lop ?? '0'} /> },
    { key: 'net', header: 'Net total', align: 'right', cell: (r) => <Money value={r.totals_ui?.net ?? '0'} strong /> },
  ];
  return (
    <div>
      <PageHeader
        title="Payroll summary"
        subtitle="Every batch payroll, newest first. Click a row to open it."
        actions={
          <Can permission="payroll.run">
            <Button icon={<Plus className="h-4 w-4" />} onClick={() => nav('/payroll/run')}>
              Run payroll
            </Button>
          </Can>
        }
      />
      <FilterBar>
        <SearchInput value={q} onChange={(v) => { setQ(v); setPage(1); }} placeholder="Search batch or month (2026-08)" className="w-72" />
      </FilterBar>
      <DataTable
        columns={cols}
        rows={list.data?.items}
        rowKey={(r) => r.id}
        loading={list.isLoading}
        error={list.error ? apiErrorMessage(list.error) : null}
        onRetry={list.refetch}
        onRowClick={(r) => nav(`/payroll/process/${r.id}`)}
        page={page}
        pageSize={20}
        total={list.data?.total}
        onPageChange={setPage}
        empty={<EmptyState title="No batch payroll yet" description="Choose a batch and a month in Run payroll." />}
      />
    </div>
  );
}
