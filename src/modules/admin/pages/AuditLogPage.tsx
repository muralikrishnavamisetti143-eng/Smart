import { useEffect, useMemo, useState } from 'react';
import { Download, FileSearch, ScrollText, ShieldCheck } from 'lucide-react';
import { toast } from 'sonner';
import { Alert, Badge, Button, DataTable, DescriptionList, Drawer, EmptyState, Field, FilterBar, Input, PageHeader, SearchInput, Select, type Column, type Tone } from '@/components/ui';
import { Can } from '@/auth/guards';
import { apiErrorMessage } from '@/lib/http';
import { dayjs, downloadText, formatDateTime, titleCase, toCsv } from '@/lib/utils';
import { env } from '@/config/env';
import { recordAuditExport, useAuditLog } from '../api';
import { AdminCrumbs } from '../components/common';
import { JsonDiff } from '../components/JsonDiff';
import type { AuditEntry } from '../types';

const KNOWN_ENTITIES = ['facility', 'master_value', 'policy', 'workflow', 'template', 'user', 'role', 'settings', 'sso', 'integration', 'retention_rule', 'custom_field', 'director_contact', 'audit_log', 'employee', 'leave_request', 'payroll_run', 'attendance'];
const PAGE = 25;

function actionTone(a: string): Tone {
  if (/deleted|retired|disabled|locked|withdrawn|deactivated|failed|rejected/.test(a)) return 'red';
  if (/created|published|activated|approved|enabled|unlocked|passed/.test(a)) return 'green';
  if (/security|role|sso|exported|mfa/.test(a)) return 'purple';
  return 'blue';
}

async function sha256(text: string) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export default function AuditLogPage() {
  const [entity, setEntity] = useState('');
  const [actor, setActor] = useState('');
  const [actorQ, setActorQ] = useState('');
  const [action, setAction] = useState('');
  const [from, setFrom] = useState(dayjs().subtract(30, 'day').format('YYYY-MM-DD'));
  const [to, setTo] = useState(dayjs().format('YYYY-MM-DD'));
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState<AuditEntry | null>(null);
  const [exporting, setExporting] = useState(false);

  useEffect(() => {
    const t = setTimeout(() => setActorQ(actor), 300);
    return () => clearTimeout(t);
  }, [actor]);
  useEffect(() => setPage(1), [entity, actorQ, action, from, to]);

  const { data, isLoading, error, refetch } = useAuditLog({ entity: entity || undefined, actor: actorQ || undefined });
  const rangeInvalid = !!from && !!to && from > to;

  const filtered = useMemo(() => {
    const fromTs = from ? dayjs.tz(from, env.timezone).startOf('day').valueOf() : -Infinity;
    const toTs = to ? dayjs.tz(to, env.timezone).endOf('day').valueOf() : Infinity;
    return (data?.items ?? [])
      .filter((a) => {
        const ts = dayjs.utc(a.timestamp).valueOf();
        return ts >= fromTs && ts <= toTs && (!action || a.action.toLowerCase().includes(action.toLowerCase()));
      })
      .sort((a, b) => (a.timestamp < b.timestamp ? 1 : -1));
  }, [data, from, to, action]);
  const rows = filtered.slice((page - 1) * PAGE, page * PAGE);
  const entities = Array.from(new Set([...KNOWN_ENTITIES, ...(data?.items ?? []).map((a) => a.entity)])).sort();

  const exportCsv = async () => {
    setExporting(true);
    try {
      const csv = toCsv(
        filtered.map((a) => ({ ...a, before: a.before == null ? '' : JSON.stringify(a.before), after: a.after == null ? '' : JSON.stringify(a.after) })),
        [
          { key: 'timestamp', label: 'Timestamp (UTC)' },
          { key: 'actor_name', label: 'Actor' },
          { key: 'actor_id', label: 'Actor ID' },
          { key: 'action', label: 'Action' },
          { key: 'entity', label: 'Entity' },
          { key: 'entity_id', label: 'Entity ID' },
          { key: 'ip', label: 'IP' },
          { key: 'before', label: 'Before' },
          { key: 'after', label: 'After' },
        ],
      );
      const hash = await sha256(csv);
      const filters = { entity, actor: actorQ, action, from, to };
      // Footer carries the SHA-256 of the body so tampering is detectable.
      downloadText(`audit-log_${from || 'start'}_${to || 'now'}.csv`, `${csv}\n# rows=${filtered.length} sha256=${hash} generated=${new Date().toISOString()}`);
      await recordAuditExport({ filters, rows: filtered.length, sha256: hash });
      toast.success(`Exported ${filtered.length} entries`, { description: `SHA-256 ${hash.slice(0, 16)}…` });
    } catch (e) {
      toast.error(apiErrorMessage(e, 'Export failed'));
    } finally {
      setExporting(false);
    }
  };

  const columns: Column<AuditEntry>[] = [
    { key: 'ts', header: 'When', cell: (a) => <span className="whitespace-nowrap text-xs">{formatDateTime(a.timestamp)}</span> },
    { key: 'actor', header: 'Actor', cell: (a) => <span className="font-medium text-ink">{a.actor_name}</span> },
    { key: 'action', header: 'Action', cell: (a) => <Badge tone={actionTone(a.action)}>{a.action}</Badge> },
    {
      key: 'entity',
      header: 'Entity',
      cell: (a) => (
        <span className="text-xs">
          {titleCase(a.entity)} <span className="font-mono text-ink-muted">{a.entity_id}</span>
        </span>
      ),
    },
    { key: 'ip', header: 'IP', cell: (a) => <span className="font-mono text-xs">{a.ip ?? '—'}</span> },
    {
      key: 'diff',
      header: <span className="sr-only">Details</span>,
      align: 'right',
      cell: (a) => (
        <Button size="sm" variant="ghost" icon={<FileSearch className="h-3.5 w-3.5" />} onClick={() => setOpen(a)}>
          Changes
        </Button>
      ),
    },
  ];

  return (
    <div>
      <PageHeader
        breadcrumbs={<AdminCrumbs items={[{ label: 'Audit log' }]} />}
        title="Audit log"
        subtitle="Append-only record of significant actions — who, what, when, with before/after values. Entries cannot be edited or deleted."
        actions={
          <Can permission="audit.export">
            <Button variant="outline" icon={<Download className="h-4 w-4" />} loading={exporting} disabled={!filtered.length || rangeInvalid} onClick={exportCsv}>
              Export CSV ({filtered.length})
            </Button>
          </Can>
        }
      />
      <FilterBar>
        <Field label="From">
          <Input type="date" value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value)} invalid={rangeInvalid} />
        </Field>
        <Field label="To">
          <Input type="date" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} invalid={rangeInvalid} />
        </Field>
        <Field label="Entity">
          <Select value={entity} onChange={(e) => setEntity(e.target.value)} placeholder="All entities" options={entities.map((e) => ({ value: e, label: titleCase(e) }))} />
        </Field>
        <Field label="Actor">
          <SearchInput value={actor} onChange={setActor} placeholder="Name contains…" />
        </Field>
        <Field label="Action">
          <SearchInput value={action} onChange={setAction} placeholder="e.g. role, published" />
        </Field>
      </FilterBar>
      {rangeInvalid && (
        <Alert tone="red" className="mb-3">
          “From” must be on or before “To”.
        </Alert>
      )}
      {data && data.total > data.items.length && (
        <Alert tone="blue" className="mb-3">
          Showing the latest {data.items.length} of {data.total} matching entries. Narrow by entity or actor to see older records.
        </Alert>
      )}
      <DataTable
        columns={columns}
        rows={rangeInvalid ? [] : rows}
        rowKey={(a) => a.id}
        loading={isLoading}
        error={error ? apiErrorMessage(error) : null}
        onRetry={() => refetch()}
        page={page}
        pageSize={PAGE}
        total={rangeInvalid ? 0 : filtered.length}
        onPageChange={setPage}
        empty={<EmptyState icon={ScrollText} title="No audit entries match" description="Widen the date range or clear filters. Configuration changes made in this console appear here immediately." />}
        dense
      />
      <p className="mt-3 flex items-center gap-1.5 text-xs text-ink-muted">
        <ShieldCheck className="h-3.5 w-3.5" aria-hidden /> Exports include a SHA-256 checksum footer and are themselves recorded in this log.
      </p>

      <Drawer open={!!open} onClose={() => setOpen(null)} width="xl" title="Audit entry">
        {open && (
          <div className="space-y-5">
            <DescriptionList
              items={[
                { label: 'When', value: formatDateTime(open.timestamp) },
                { label: 'Actor', value: `${open.actor_name} (${open.actor_id})` },
                { label: 'Action', value: <Badge tone={actionTone(open.action)}>{open.action}</Badge> },
                { label: 'Entity', value: `${titleCase(open.entity)} · ${open.entity_id}` },
                { label: 'IP address', value: open.ip ?? '—' },
                { label: 'Entry ID', value: <span className="font-mono text-xs">{open.id}</span> },
              ]}
            />
            <div>
              <h3 className="mb-2 text-sm font-semibold text-ink">Before / after</h3>
              <JsonDiff before={open.before} after={open.after} />
            </div>
          </div>
        )}
      </Drawer>
    </div>
  );
}
