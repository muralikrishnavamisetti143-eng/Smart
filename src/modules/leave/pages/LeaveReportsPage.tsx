import { useState } from 'react';
import { Download } from 'lucide-react';
import { toOptions, useDepartments } from '@/api/lookups';
import { Button, Card, DataTable, EmptyState, FilterBar, PageHeader, Select, StatCard, Tabs, type Column } from '@/components/ui';
import { apiErrorMessage } from '@/lib/http';
import { dayjs, downloadText, formatMoney, titleCase, toCsv } from '@/lib/utils';
import { useLeaveReport, useLeaveTypes } from '../api';
import { LeaveTabs } from '../components/shared';

const REPORTS: Record<string, { label: string; columns: string[]; money?: string[] }> = {
  balance: { label: 'Leave balance', columns: ['employee_code', 'name', 'department', 'type', 'accrued', 'used', 'pending', 'available'] },
  availed: { label: 'Leave availed', columns: ['employee_code', 'name', 'department', 'type', 'requests', 'days'] },
  liability: { label: 'Leave liability', columns: ['employee_code', 'name', 'department', 'type', 'days', 'rate_per_day', 'amount'], money: ['rate_per_day', 'amount'] },
};

type Row = Record<string, string | number>;

export default function LeaveReportsPage() {
  const [key, setKey] = useState('balance');
  const [dept, setDept] = useState('');
  const [type, setType] = useState('');
  const [year, setYear] = useState(dayjs().year());
  const deps = useDepartments();
  const types = useLeaveTypes();
  const def = REPORTS[key]!;
  const q = useLeaveReport(key, { department_id: dept || undefined, type_code: key === 'liability' ? undefined : type || undefined, year: key === 'availed' ? year : undefined });
  const rows = (q.data?.rows ?? []).map((r, i) => ({ ...r, __id: String(i) })) as (Row & { __id: string })[];
  const cols: Column<Row & { __id: string }>[] = def.columns.map((c) => ({
    key: c,
    header: c === 'employee_code' ? 'Code' : titleCase(c),
    align: typeof rows[0]?.[c] === 'number' || def.money?.includes(c) ? 'right' : 'left',
    cell: (r) => (def.money?.includes(c) ? formatMoney(String(r[c])) : String(r[c] ?? '')),
  }));
  const totalDays = rows.reduce((a, r) => a + Number(r.days ?? r.available ?? 0), 0);

  const exportCsv = () =>
    downloadText(
      `leave-${key}-${dayjs().format('YYYYMMDD')}.csv`,
      toCsv(
        rows.map(({ __id: _drop, ...r }) => r),
        def.columns.map((c) => ({ key: c, label: c === 'employee_code' ? 'Code' : titleCase(c) })),
      ),
    );

  return (
    <div>
      <PageHeader title="Leave" subtitle="Reports reconcile to the ledger; sensitive reasons are never included." />
      <LeaveTabs />
      <Tabs className="mb-4" value={key} onChange={setKey} tabs={Object.entries(REPORTS).map(([k, v]) => ({ key: k, label: v.label }))} />
      <FilterBar>
        <Select aria-label="Department" value={dept} onChange={(e) => setDept(e.target.value)} placeholder="All departments" options={toOptions(deps.data)} className="w-56" />
        {key !== 'liability' && <Select aria-label="Leave type" value={type} onChange={(e) => setType(e.target.value)} placeholder="All types" options={(types.data ?? []).map((t) => ({ value: t.code, label: t.name }))} className="w-48" />}
        {key === 'availed' && (
          <Select
            aria-label="Year"
            value={String(year)}
            onChange={(e) => setYear(Number(e.target.value))}
            options={[dayjs().year() - 1, dayjs().year()].map((y) => ({ value: String(y), label: String(y) }))}
            className="w-28"
          />
        )}
        <Button className="ml-auto" variant="outline" icon={<Download className="h-4 w-4" />} disabled={!rows.length} onClick={exportCsv}>
          Export CSV
        </Button>
      </FilterBar>
      {q.data && (
        <div className="mb-4 grid grid-cols-1 gap-3 sm:grid-cols-3">
          <StatCard label="Rows" value={rows.length} tone="gray" />
          <StatCard label={key === 'balance' ? 'Total available days' : key === 'availed' ? 'Total days availed' : 'Unused EL days'} value={Math.round(totalDays * 10) / 10} tone="blue" />
          {key === 'liability' && <StatCard label="Total liability (est.)" value={formatMoney(q.data.total)} tone="amber" />}
        </div>
      )}
      <DataTable dense columns={cols} rows={rows} rowKey={(r) => r.__id} loading={q.isLoading} error={q.isError ? apiErrorMessage(q.error) : null} onRetry={() => q.refetch()} empty={<EmptyState title="No data for these filters" />} />
      {key === 'liability' && (
        <Card className="mt-3" padded>
          <p className="text-xs text-ink-muted">Liability = unused Earned Leave × per-day basic. Values are decimal strings from the server; totals are not recomputed in the browser.</p>
        </Card>
      )}
    </div>
  );
}
