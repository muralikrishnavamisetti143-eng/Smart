import { useState } from 'react';
import { Plus } from 'lucide-react';
import { Button, DataTable, EmptyState, FilterBar, PageHeader, Select, type Column } from '@/components/ui';
import { apiErrorMessage } from '@/lib/http';
import { formatDate, formatMoney } from '@/lib/utils';
import { useCompanies, usePayments, type Payment } from '../api';
import { methodLabel, RecordPaymentModal } from '../components';

export default function PaymentsPage() {
  const [page, setPage] = useState(1);
  const [company, setCompany] = useState('');
  const [add, setAdd] = useState(false);
  const companies = useCompanies();
  const q = usePayments(page, company);
  const cols: Column<Payment>[] = [
    { key: 'no', header: 'Invoice', cell: (p) => p.invoice_no },
    { key: 'co', header: 'Company', cell: (p) => <span className="font-medium text-ink">{p.company}</span> },
    { key: 'plan', header: 'Plan', cell: (p) => `${p.plan}, ${p.employees} employees` },
    { key: 'on', header: 'Received', cell: (p) => formatDate(p.paid_on) },
    { key: 'how', header: 'Method', cell: (p) => `${methodLabel(p.method)}, ${p.reference}` },
    { key: 'net', header: 'Amount', align: 'right', cell: (p) => formatMoney(p.net) },
    { key: 'gst', header: 'GST', align: 'right', cell: (p) => formatMoney(p.gst) },
    { key: 'tot', header: 'Total', align: 'right', cell: (p) => <strong>{formatMoney(p.total)}</strong> },
  ];
  return (
    <div>
      <PageHeader
        title="Transactions"
        subtitle="Payments received from companies."
        actions={
          <Button icon={<Plus className="h-4 w-4" />} onClick={() => setAdd(true)}>
            Record payment
          </Button>
        }
      />
      <FilterBar>
        <Select
          aria-label="Company"
          placeholder="All companies"
          className="max-w-xs"
          value={company}
          onChange={(e) => {
            setCompany(e.target.value);
            setPage(1);
          }}
          options={(companies.data ?? []).map((c) => ({ value: c.id, label: c.name }))}
        />
      </FilterBar>
      <DataTable columns={cols} rows={q.data?.items} rowKey={(p) => p.id} loading={q.isLoading} error={q.error ? apiErrorMessage(q.error) : null} onRetry={() => q.refetch()} page={page} pageSize={q.data?.page_size} total={q.data?.total} onPageChange={setPage} empty={<EmptyState title="No payments recorded" />} />
      {add && <RecordPaymentModal open onClose={() => setAdd(false)} />}
    </div>
  );
}
