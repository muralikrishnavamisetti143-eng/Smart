import { useState } from 'react';
import { DataTable, PageHeader, type Column } from '@/components/ui';
import { apiErrorMessage } from '@/lib/http';
import { formatDateTime, titleCase } from '@/lib/utils';
import { useAudit, type AuditRow } from '../api';
import { actionLabel } from '../labels';

const details = (d: Record<string, unknown>) =>
  Object.entries(d)
    .map(([k, v]) => `${titleCase(k)}: ${Array.isArray(v) ? v.join(', ') : String(v)}`)
    .join('; ');

export default function AuditPage() {
  const [page, setPage] = useState(1);
  const q = useAudit(page);
  const cols: Column<AuditRow>[] = [
    { key: 'at', header: 'When', cell: (r) => <span className="whitespace-nowrap">{formatDateTime(r.at)}</span> },
    { key: 'who', header: 'Super Admin', cell: (r) => r.actor ?? 'System' },
    { key: 'what', header: 'Action', cell: (r) => <span className="font-medium text-ink">{actionLabel(r.action)}</span> },
    { key: 'co', header: 'Company', cell: (r) => r.company ?? '—' },
    { key: 'det', header: 'Details', cell: (r) => details(r.details) || '—' },
  ];
  return (
    <div>
      <PageHeader title="Activity Log" subtitle="Everything Super Admins did on the platform." />
      <DataTable columns={cols} rows={q.data?.items} rowKey={(r) => r.id} loading={q.isLoading} error={q.error ? apiErrorMessage(q.error) : null} onRetry={() => q.refetch()} page={page} pageSize={q.data?.page_size} total={q.data?.total} onPageChange={setPage} />
    </div>
  );
}
