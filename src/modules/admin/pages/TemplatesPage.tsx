import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Bell, FileText, Mail, MessageCircle, MessageSquare, Plus, Smartphone } from 'lucide-react';
import { Badge, Button, DataTable, EmptyState, FilterBar, PageHeader, SearchInput, Select, StatusBadge, Tabs, type Column } from '@/components/ui';
import { apiErrorMessage } from '@/lib/http';
import { formatDateTime, titleCase } from '@/lib/utils';
import { useMergeFields, useTemplates } from '../api';
import { AdminCrumbs, VersionBadge } from '../components/common';
import { LOCALES } from '../lib/templates';
import type { Template, TemplateChannel } from '../types';

export const CHANNELS: { value: TemplateChannel; label: string }[] = [
  { value: 'email', label: 'Email' },
  { value: 'sms', label: 'SMS' },
  { value: 'push', label: 'Push' },
  { value: 'in_app', label: 'In-app' },
  { value: 'whatsapp', label: 'WhatsApp' },
];

export const CHANNEL_ICON = { email: Mail, sms: MessageSquare, push: Smartphone, in_app: Bell, whatsapp: MessageCircle } as const;

export default function TemplatesPage() {
  const nav = useNavigate();
  const [kind, setKind] = useState<'notification' | 'document'>('notification');
  const [q, setQ] = useState('');
  const [channel, setChannel] = useState('');
  const [status, setStatus] = useState('');
  const { data, isLoading, error, refetch } = useTemplates({ kind, q: q || undefined, channel: channel || undefined, status: status || undefined });
  const mf = useMergeFields();
  const eventLabel = (e?: string | null) => mf.data?.events.find((x) => x.event === e)?.label ?? e ?? '—';

  const columns: Column<Template>[] = [
    {
      key: 'name',
      header: 'Template',
      cell: (t) => {
        const Icon = t.kind === 'document' ? FileText : CHANNEL_ICON[t.channel ?? 'email'];
        return (
          <div className="flex items-start gap-2">
            <Icon className="mt-0.5 h-4 w-4 shrink-0 text-brand-600" aria-hidden />
            <div>
              <p className="font-medium text-ink">{t.name}</p>
              {t.subject && <p className="max-w-sm truncate text-xs text-ink-muted">{t.subject}</p>}
            </div>
          </div>
        );
      },
    },
    kind === 'notification'
      ? { key: 'event', header: 'Event', cell: (t: Template) => eventLabel(t.event) }
      : { key: 'type', header: 'Document type', cell: (t: Template) => titleCase(t.doc_type) },
    ...(kind === 'notification' ? [{ key: 'channel', header: 'Channel', cell: (t: Template) => <Badge tone="blue">{CHANNELS.find((c) => c.value === t.channel)?.label}</Badge> }] : []),
    { key: 'locale', header: 'Locale', cell: (t) => LOCALES.find((l) => l.value === t.locale)?.label ?? t.locale },
    { key: 'fields', header: 'Merge fields', align: 'right', cell: (t) => t.merge_fields.length },
    { key: 'version', header: 'Version', cell: (t) => <VersionBadge version={t.version} /> },
    { key: 'updated', header: 'Updated', cell: (t) => <span className="text-xs">{formatDateTime(t.updated_at)}</span> },
    { key: 'status', header: 'Status', cell: (t) => <StatusBadge status={t.status} /> },
  ];

  return (
    <div>
      <PageHeader
        breadcrumbs={<AdminCrumbs items={[{ label: 'Templates' }]} />}
        title="Templates"
        subtitle="One active template per event × channel × language (or document type × language). Activation is blocked while any merge field is unresolved."
        actions={
          <Button icon={<Plus className="h-4 w-4" />} onClick={() => nav(`/admin/templates/new?kind=${kind}`)}>
            New {kind === 'notification' ? 'notification' : 'document'} template
          </Button>
        }
      />
      <Tabs
        className="mb-4"
        value={kind}
        onChange={(k) => {
          setKind(k as 'notification' | 'document');
          setChannel('');
        }}
        tabs={[
          { key: 'notification', label: 'Notifications' },
          { key: 'document', label: 'Documents & letters' },
        ]}
      />
      <FilterBar>
        <SearchInput value={q} onChange={setQ} placeholder="Search templates" className="w-60" />
        {kind === 'notification' && <Select value={channel} onChange={(e) => setChannel(e.target.value)} placeholder="All channels" options={CHANNELS} aria-label="Channel" />}
        <Select
          value={status}
          onChange={(e) => setStatus(e.target.value)}
          placeholder="All statuses"
          options={[
            { value: 'active', label: 'Active' },
            { value: 'draft', label: 'Draft' },
            { value: 'inactive', label: 'Inactive' },
          ]}
          aria-label="Status"
        />
      </FilterBar>
      <DataTable
        columns={columns}
        rows={data?.items}
        rowKey={(t) => t.id}
        loading={isLoading}
        error={error ? apiErrorMessage(error) : null}
        onRetry={() => refetch()}
        onRowClick={(t) => nav(`/admin/templates/${t.id}`)}
        empty={<EmptyState icon={FileText} title="No templates match" action={<Button onClick={() => nav(`/admin/templates/new?kind=${kind}`)}>New template</Button>} />}
      />
    </div>
  );
}
