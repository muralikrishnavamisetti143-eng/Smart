import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { toast } from 'sonner';
import { Download, FileBarChart2, Share2, Trash2 } from 'lucide-react';
import { Badge, Button, ConfirmDialog, DataTable, EmptyState, PageHeader, StatusBadge, Tabs } from '@/components/ui';
import { usePermissions } from '@/auth/store';
import { apiErrorMessage } from '@/lib/http';
import { downloadText, formatDate, formatDateTime } from '@/lib/utils';
import { downloadOutput, useDeleteAdhoc, useOutputs, useReportCatalog } from '../api';
import type { Output, ReportDef } from '../types';
import { ShareModal } from './Builder';

export function MyReportsPage() {
  const nav = useNavigate();
  const { can } = usePermissions();
  const [tab, setTab] = useState('outputs');
  const outputs = useOutputs();
  const catalog = useReportCatalog();
  const del = useDeleteAdhoc();
  const [share, setShare] = useState<ReportDef | null>(null);
  const [remove, setRemove] = useState<ReportDef | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const canExport = can(['reports.export', 'reports.build']);
  const saved = (catalog.data ?? []).filter((r) => r.kind === 'adhoc');

  const download = async (o: Output) => {
    setBusy(o.id);
    try {
      const f = await downloadOutput(o.id);
      if (f.url) window.open(f.url, '_blank', 'noopener');
      else downloadText(f.file_name, f.content, f.mime);
    } catch (e) {
      toast.error(apiErrorMessage(e));
    } finally {
      setBusy(null);
    }
  };

  return (
    <div>
      <PageHeader title="My reports" subtitle="Delivered and exported outputs, plus your saved ad-hoc reports." actions={can('reports.build') ? <Link to="/reports/builder"><Button>New ad-hoc report</Button></Link> : undefined} />
      <Tabs
        className="mb-4"
        value={tab}
        onChange={setTab}
        tabs={[
          { key: 'outputs', label: 'Outputs', count: outputs.data?.length },
          { key: 'saved', label: 'Saved & shared reports', count: saved.length },
        ]}
      />
      {tab === 'outputs' ? (
        <DataTable
          rows={outputs.data}
          rowKey={(o) => o.id}
          loading={outputs.isLoading}
          error={outputs.error ? apiErrorMessage(outputs.error) : null}
          onRetry={() => outputs.refetch()}
          empty={<EmptyState icon={FileBarChart2} title="No outputs yet" description="Exports and scheduled deliveries appear here." action={<Link to="/reports"><Button variant="outline">Browse reports</Button></Link>} />}
          columns={[
            { key: 'n', header: 'Report', cell: (o) => <Link to={`/reports/${o.report_id}`} className="font-medium text-ink hover:underline">{o.report_name}</Link> },
            { key: 'f', header: 'Format', cell: (o) => <Badge>{o.format === 'xlsx' ? 'Excel' : o.format.toUpperCase()}</Badge> },
            { key: 's', header: 'Status', cell: (o) => <StatusBadge status={o.status === 'ready' ? 'completed' : 'in_progress'} label={o.status === 'ready' ? 'Ready' : 'Generating…'} /> },
            { key: 'src', header: 'Source', cell: (o) => <span className="text-xs capitalize">{o.source}</span> },
            { key: 'r', header: 'Rows', align: 'right', cell: (o) => o.row_count ?? '—' },
            { key: 'sz', header: 'Size', align: 'right', cell: (o) => (o.size_kb ? `${o.size_kb} KB` : '—') },
            { key: 'c', header: 'Created', cell: (o) => formatDateTime(o.created_at) },
            { key: 'k', header: 'Kept until', cell: (o) => formatDate(o.retain_until) },
            {
              key: 'd',
              header: '',
              cell: (o) => (
                <span title={canExport ? undefined : 'Your role has no export right'}>
                  <Button size="sm" variant="outline" icon={<Download className="h-3.5 w-3.5" />} disabled={o.status !== 'ready' || !canExport} loading={busy === o.id} onClick={() => download(o)}>
                    Download
                  </Button>
                </span>
              ),
            },
          ]}
        />
      ) : (
        <DataTable
          rows={saved}
          rowKey={(r) => r.id}
          loading={catalog.isLoading}
          error={catalog.error ? apiErrorMessage(catalog.error) : null}
          onRetry={() => catalog.refetch()}
          onRowClick={(r) => nav(`/reports/${r.id}`)}
          empty={<EmptyState title="No saved reports" description="Build an ad-hoc report and save it to see it here." />}
          columns={[
            { key: 'n', header: 'Report', cell: (r) => <div><p className="font-medium text-ink">{r.name}</p><p className="text-xs text-ink-muted">{r.dataset}</p></div> },
            { key: 'o', header: 'Owner', cell: (r) => r.owner_name ?? '—' },
            { key: 's', header: 'Shared with', cell: (r) => (r.shared_with?.length ? <span className="text-xs">{r.shared_with.join(', ')}</span> : <span className="text-xs text-ink-muted">Private</span>) },
            {
              key: 'a',
              header: '',
              cell: (r) =>
                can('reports.build') ? (
                  <div className="flex gap-1" onClick={(e) => e.stopPropagation()}>
                    <Button size="icon" variant="ghost" aria-label={`Share ${r.name}`} onClick={() => setShare(r)}>
                      <Share2 className="h-4 w-4" />
                    </Button>
                    <Button size="icon" variant="ghost" aria-label={`Delete ${r.name}`} onClick={() => setRemove(r)}>
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  </div>
                ) : null,
            },
          ]}
        />
      )}
      <ShareModal report={share} open={!!share} onClose={() => setShare(null)} />
      <ConfirmDialog
        open={!!remove}
        onClose={() => setRemove(null)}
        title="Delete saved report?"
        message={`“${remove?.name}” will be removed for you and everyone it is shared with.`}
        tone="danger"
        confirmLabel="Delete"
        loading={del.isPending}
        onConfirm={() => remove && del.mutate(remove.id, { onSuccess: () => setRemove(null) })}
      />
    </div>
  );
}
