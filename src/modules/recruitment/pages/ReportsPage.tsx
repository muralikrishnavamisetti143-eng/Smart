import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { ArrowLeft, Download } from 'lucide-react';
import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { Button, Card, DataTable, EmptyState, Field, FilterBar, Input, PageHeader, Tabs, type Column } from '@/components/ui';
import { apiErrorMessage } from '@/lib/http';
import { downloadText, toCsv, titleCase } from '@/lib/utils';
import { logReportExport, useReport } from '../api';

const REPORTS = [
  { key: 'funnel', label: 'Funnel / conversion' },
  { key: 'source', label: 'Source effectiveness' },
  { key: 'time_to_hire', label: 'Time to hire' },
  { key: 'offers', label: 'Offer acceptance' },
  { key: 'rejections', label: 'Rejection reasons' },
  { key: 'requisitions', label: 'Open requisitions' },
];

type Row = Record<string, string | number | null>;

export default function ReportsPage() {
  const [sp, setSp] = useSearchParams();
  const tab = sp.get('tab') ?? 'funnel';
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const r = useReport(tab, { from: from || undefined, to: to || undefined });

  const columns: Column<Row>[] = (r.data?.columns ?? []).map((c) => ({
    key: c.key,
    header: c.label,
    align: typeof r.data?.rows[0]?.[c.key] === 'number' ? 'right' : 'left',
    cell: (row) => {
      const v = row[c.key];
      return typeof v === 'string' && ['status', 'outcome', 'stage'].includes(c.key) ? titleCase(v) : (v ?? '—');
    },
  }));

  const exportCsv = async () => {
    if (!r.data) return;
    await logReportExport(tab).catch(() => undefined);
    downloadText(`recruitment-${tab}-${new Date().toISOString().slice(0, 10)}.csv`, toCsv(r.data.rows, r.data.columns.map((c) => ({ key: c.key, label: c.label }))));
  };

  const chart =
    r.data && r.data.rows.length > 0 && (tab === 'funnel' || tab === 'source') ? (
      <Card className="mb-4">
        <div className="h-64">
          <ResponsiveContainer width="100%" height="100%">
            {tab === 'funnel' ? (
              <BarChart data={r.data.rows}>
                <CartesianGrid strokeDasharray="3 3" vertical={false} />
                <XAxis dataKey="job" tick={{ fontSize: 11 }} interval={0} />
                <YAxis allowDecimals={false} tick={{ fontSize: 12 }} />
                <Tooltip />
                <Legend wrapperStyle={{ fontSize: 12 }} />
                <Bar dataKey="applied" fill="#94a3b8" />
                <Bar dataKey="interview" fill="#3b82f6" />
                <Bar dataKey="offer" fill="#0d9488" />
                <Bar dataKey="hired" fill="#059669" />
              </BarChart>
            ) : (
              <BarChart data={r.data.rows}>
                <CartesianGrid strokeDasharray="3 3" vertical={false} />
                <XAxis dataKey="source" tick={{ fontSize: 12 }} />
                <YAxis allowDecimals={false} tick={{ fontSize: 12 }} />
                <Tooltip />
                <Legend wrapperStyle={{ fontSize: 12 }} />
                <Bar dataKey="applications" fill="#60a5fa" />
                <Bar dataKey="interviewed" fill="#3b82f6" />
                <Bar dataKey="hired" fill="#059669" />
              </BarChart>
            )}
          </ResponsiveContainer>
        </div>
      </Card>
    ) : null;

  return (
    <div>
      <PageHeader
        breadcrumbs={
          <Link to="/recruitment" className="inline-flex items-center gap-1 hover:text-ink">
            <ArrowLeft className="h-3 w-3" /> Recruitment
          </Link>
        }
        title="Recruitment reports"
        subtitle="Scoped to your role. Exports are audited."
        actions={
          <Button variant="outline" icon={<Download className="h-4 w-4" />} onClick={exportCsv} disabled={!r.data?.rows.length}>
            Export CSV
          </Button>
        }
      />
      <Tabs className="mb-4" tabs={REPORTS} value={tab} onChange={(k) => setSp({ tab: k }, { replace: true })} />
      {tab !== 'requisitions' && (
        <FilterBar>
          <Field label="Applied from">
            <Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
          </Field>
          <Field label="Applied to">
            <Input type="date" value={to} onChange={(e) => setTo(e.target.value)} />
          </Field>
        </FilterBar>
      )}
      {chart}
      <DataTable
        columns={columns.length ? columns : [{ key: 'x', header: '', cell: () => null }]}
        rows={r.data?.rows}
        rowKey={(row) => JSON.stringify(row)}
        loading={r.isLoading}
        error={r.isError ? apiErrorMessage(r.error) : null}
        onRetry={() => r.refetch()}
        empty={<EmptyState title="No data for this period" />}
      />
    </div>
  );
}
