import { useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { ClipboardList, Plus } from 'lucide-react';
import { Button, DataTable, EmptyState, FilterBar, PageHeader, SearchInput, Select, StatusBadge, Tabs, type Column } from '@/components/ui';
import { Can } from '@/auth/guards';
import { toOptions, useDepartments } from '@/api/lookups';
import { apiErrorMessage } from '@/lib/http';
import { formatDate, titleCase } from '@/lib/utils';
import { useRequisitions } from '../api';
import type { Requisition } from '../types';
import { BudgetIndicator } from '../components/shared';
import { RequisitionForm } from '../components/RequisitionForm';

const TABS = [
  { key: 'all', label: 'All', status: undefined },
  { key: 'pending', label: 'Awaiting approval', status: 'submitted,under_review' },
  { key: 'open', label: 'Approved / open', status: 'approved,open' },
  { key: 'draft', label: 'Drafts', status: 'draft' },
  { key: 'done', label: 'Filled / closed / rejected', status: 'filled,closed,rejected' },
];

export default function RequisitionsPage() {
  const nav = useNavigate();
  const [sp, setSp] = useSearchParams();
  const [tab, setTab] = useState('all');
  const [q, setQ] = useState('');
  const [dept, setDept] = useState('');
  const [page, setPage] = useState(1);
  const [formOpen, setFormOpen] = useState(false);
  const departments = useDepartments();
  const status = TABS.find((t) => t.key === tab)?.status;
  const list = useRequisitions({ status, q: q || undefined, department_id: dept || undefined, page, page_size: 20 });

  useEffect(() => {
    if (sp.get('new')) {
      setFormOpen(true);
      sp.delete('new');
      setSp(sp, { replace: true });
    }
  }, [sp, setSp]);

  const columns: Column<Requisition>[] = [
    { key: 'req_no', header: 'Req #', cell: (r) => <span className="font-mono text-xs text-ink">{r.req_no}</span> },
    {
      key: 'title',
      header: 'Position',
      cell: (r) => (
        <div>
          <p className="font-medium text-ink">{r.title}</p>
          <p className="text-xs text-ink-muted">
            {r.designation_name} · {titleCase(r.employment_type)}
          </p>
        </div>
      ),
    },
    { key: 'dept', header: 'Department', cell: (r) => r.department_name },
    { key: 'hc', header: 'Filled / HC', align: 'center', cell: (r) => `${r.filled_count} / ${r.headcount}` },
    { key: 'budget', header: 'Budget', cell: (r) => <BudgetIndicator budget={r.budget} compact /> },
    { key: 'by', header: 'Raised by', cell: (r) => r.requested_by?.name ?? '—' },
    { key: 'status', header: 'Status', cell: (r) => <StatusBadge status={r.status} /> },
    { key: 'created', header: 'Raised', cell: (r) => formatDate(r.created_at) },
  ];

  return (
    <div>
      <PageHeader
        title="Requisitions"
        subtitle="Manpower requests raised by departments and approved against sanctioned headcount."
        actions={
          <Can permission={['recruitment.requisition.create', 'recruitment.manage']}>
            <Button icon={<Plus className="h-4 w-4" />} onClick={() => setFormOpen(true)}>
              New requisition
            </Button>
          </Can>
        }
      />
      <Tabs
        className="mb-4"
        tabs={TABS.map((t) => ({ key: t.key, label: t.label }))}
        value={tab}
        onChange={(k) => {
          setTab(k);
          setPage(1);
        }}
      />
      <FilterBar>
        <SearchInput value={q} onChange={(v) => { setQ(v); setPage(1); }} placeholder="Search title or req #" className="w-64" />
        <Select value={dept} onChange={(e) => { setDept(e.target.value); setPage(1); }} options={toOptions(departments.data)} placeholder="All departments" className="w-56" />
      </FilterBar>
      <DataTable
        columns={columns}
        rows={list.data?.items}
        rowKey={(r) => r.id}
        loading={list.isLoading}
        error={list.isError ? apiErrorMessage(list.error) : null}
        onRetry={() => list.refetch()}
        onRowClick={(r) => nav(`/recruitment/requisitions/${r.id}`)}
        page={page}
        pageSize={20}
        total={list.data?.total}
        onPageChange={setPage}
        empty={
          <EmptyState
            icon={ClipboardList}
            title="No requisitions"
            description="Raise a requisition when your department needs a post filled."
            action={
              <Can permission={['recruitment.requisition.create', 'recruitment.manage']}>
                <Button size="sm" onClick={() => setFormOpen(true)}>
                  New requisition
                </Button>
              </Can>
            }
          />
        }
      />
      <RequisitionForm open={formOpen} onClose={() => setFormOpen(false)} onSaved={(r) => nav(`/recruitment/requisitions/${r.id}`)} />
    </div>
  );
}
