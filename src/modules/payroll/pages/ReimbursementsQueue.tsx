import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Copy } from 'lucide-react';
import { Badge, DataTable, EmptyState, FilterBar, PageHeader, SearchInput, Select, Tabs, type Column } from '@/components/ui';
import { usePermissions } from '@/auth/store';
import { apiErrorMessage } from '@/lib/http';
import { formatDate } from '@/lib/utils';
import { useClaimsQueue } from '../api';
import { ClaimDrawer } from '../components/ClaimDetail';
import { CLAIM_CATEGORIES, EmployeeCell, Money, PayStatus, labelOf } from '../components/common';
import type { Claim } from '../types';

export default function ReimbursementsQueue() {
  const { can } = usePermissions();
  const [sp, setSp] = useSearchParams();
  const finance = can(['reimbursement.review', 'reimbursement.pay']);
  const queue = sp.get('queue') ?? (finance ? (can('reimbursement.review') ? 'finance' : 'payable') : 'manager');
  const [q, setQ] = useState('');
  const [category, setCategory] = useState('');
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState<string | null>(null);
  const list = useClaimsQueue({ queue, q: q || undefined, category: category || undefined, page, page_size: 20 });

  const cols: Column<Claim>[] = [
    { key: 'no', header: 'Claim', cell: (c) => <div><p className="font-medium text-ink">{c.claim_no}</p><p className="text-xs text-ink-muted">{formatDate(c.expense_date)}</p></div> },
    { key: 'emp', header: 'Employee', cell: (c) => <EmployeeCell employee={c.employee} /> },
    { key: 'cat', header: 'Category / purpose', cell: (c) => <div className="max-w-xs"><p>{labelOf(CLAIM_CATEGORIES, c.category)}</p><p className="truncate text-xs text-ink-muted">{c.purpose}</p></div> },
    { key: 'claimed', header: 'Claimed', align: 'right', cell: (c) => <Money value={c.amount} /> },
    { key: 'approved', header: 'Approved', align: 'right', cell: (c) => <Money value={c.approved_amount} /> },
    { key: 'status', header: 'Status', cell: (c) => <PayStatus status={c.status} kind="claim" /> },
    {
      key: 'flags',
      header: '',
      cell: (c) => (
        <div className="flex flex-wrap gap-1">
          {c.duplicate_of.length > 0 && c.status !== 'paid' && (
            <Badge tone="amber" icon={<Copy className="h-3 w-3" />}>
              Possible duplicate
            </Badge>
          )}
          {c.payout_mode === 'payroll' && c.status !== 'paid' && <Badge tone="blue">Queued for payroll</Badge>}
        </div>
      ),
    },
  ];

  return (
    <div>
      <PageHeader title="Reimbursements" subtitle="Manager checks business purpose → Finance checks policy & duplicates → Finance records payment. Claimed and approved amounts are kept separate." />
      <Tabs
        className="mb-4"
        value={queue}
        onChange={(k) => {
          setSp({ queue: k });
          setPage(1);
        }}
        tabs={[
          { key: 'manager', label: 'Manager review', hidden: !can('approvals.decide') },
          { key: 'finance', label: 'Finance review', hidden: !can('reimbursement.review') },
          { key: 'payable', label: 'Ready to pay', hidden: !can('reimbursement.pay') },
          { key: 'paid', label: 'Paid', hidden: !finance },
          { key: 'all', label: 'All claims', hidden: !finance },
        ]}
      />
      <FilterBar>
        <SearchInput value={q} onChange={(v) => { setQ(v); setPage(1); }} placeholder="Search claim, employee, purpose" className="w-72" />
        <Select options={CLAIM_CATEGORIES} placeholder="All categories" value={category} onChange={(e) => { setCategory(e.target.value); setPage(1); }} className="w-52" aria-label="Category" />
      </FilterBar>
      <DataTable
        columns={cols}
        rows={list.data?.items}
        rowKey={(c) => c.id}
        loading={list.isLoading}
        error={list.error ? apiErrorMessage(list.error) : null}
        onRetry={list.refetch}
        onRowClick={(c) => setOpen(c.id)}
        page={page}
        pageSize={20}
        total={list.data?.total}
        onPageChange={setPage}
        empty={<EmptyState title="Queue is clear" description="Nothing waiting in this queue." />}
      />
      <ClaimDrawer id={open} onClose={() => setOpen(null)} />
    </div>
  );
}
