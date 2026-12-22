import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Eye, MapPinned, Pencil, Plus, Trash2 } from 'lucide-react';
import { Badge, Button, ConfirmDialog, DataTable, DescriptionList, Drawer, EmptyState, PageHeader, StatusBadge, type Column, type Tone } from '@/components/ui';
import { Can } from '@/auth/guards';
import { apiErrorMessage } from '@/lib/http';
import { formatDateTime } from '@/lib/utils';
import { MODE_INFO, useDeleteGeoPolicy, useGeoPolicies, useGeoPolicy, type GeoPolicyMode, type GeoPolicySummary, type GeoPolicyVersion } from '../geoPoliciesApi';

const MODE_TONE: Record<GeoPolicyMode, Tone> = { office: 'blue', work_from_home: 'purple', hybrid: 'teal', anywhere: 'green', field: 'amber' };
const DAY = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const RULE = { inside_only: 'Inside location only', anywhere: 'Anywhere' } as const;
const DEVICE = { mobile: 'Mobile app only', web: 'Web only', both: 'Mobile and web' } as const;

export function VersionLabel({ p }: { p: Pick<GeoPolicySummary, 'current_version' | 'draft_version'> }) {
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5 text-sm">
      {p.current_version ? <Badge tone="green">v{p.current_version} (published)</Badge> : <span className="text-ink-muted">Not published</span>}
      {p.draft_version ? <Badge tone="amber">draft v{p.draft_version}</Badge> : null}
    </span>
  );
}

export default function GeoPoliciesPage() {
  const navigate = useNavigate();
  const list = useGeoPolicies();
  const [view, setView] = useState<string | null>(null);
  const [del, setDel] = useState<GeoPolicySummary | null>(null);
  const remove = useDeleteGeoPolicy(() => setDel(null));

  const columns: Column<GeoPolicySummary>[] = [
    {
      key: 'name',
      header: 'Policy Name',
      cell: (p) => (
        <div className="min-w-0">
          <p className="font-medium text-ink">{p.name}</p>
          {p.description && <p className="truncate text-xs text-ink-muted">{p.description}</p>}
        </div>
      ),
    },
    { key: 'mode', header: 'Mode', cell: (p) => <Badge tone={MODE_TONE[p.mode]}>{p.mode_label}</Badge> },
    { key: 'version', header: 'Current Version', cell: (p) => <VersionLabel p={p} /> },
    {
      key: 'loc',
      header: 'Locations',
      cell: (p) => (p.locations.length ? <span className="text-xs">{p.locations.map((l) => `${l.name}${l.radius_m ? ` (${l.radius_m} m)` : ''}`).join(', ')}</span> : <span className="text-xs text-ink-muted">—</span>),
    },
    { key: 'emp', header: 'Employees', align: 'right', cell: (p) => p.employee_count },
    { key: 'status', header: 'Status', cell: (p) => <StatusBadge status={p.status} /> },
    {
      key: 'act',
      header: 'Actions',
      align: 'right',
      cell: (p) => (
        <div className="flex justify-end gap-1">
          <Button size="sm" variant="ghost" icon={<Eye className="h-3.5 w-3.5" />} aria-label={`View ${p.name}`} onClick={() => setView(p.id)} />
          <Can permission={['attendance.geofence.manage', 'attendance.edit']}>
            <Button size="sm" variant="ghost" icon={<Pencil className="h-3.5 w-3.5" />} aria-label={`Edit ${p.name}`} onClick={() => navigate(`/attendance/geo-policies/${p.id}/edit`)} />
            <Button size="sm" variant="ghost" icon={<Trash2 className="h-3.5 w-3.5 text-red-600" />} aria-label={`Delete ${p.name}`} onClick={() => setDel(p)} />
          </Can>
        </div>
      ),
    },
  ];

  return (
    <div>
      <PageHeader
        title="Geo Policies"
        subtitle="Where employees may punch in and out. Employees are assigned automatically from their Work Preference; every change is saved as a new version."
        actions={
          <Can permission={['attendance.geofence.manage', 'attendance.edit']}>
            <Link to="/attendance/geo-policies/new">
              <Button icon={<Plus className="h-4 w-4" />}>Create Policy</Button>
            </Link>
          </Can>
        }
      />
      <DataTable
        columns={columns}
        rows={list.data}
        rowKey={(p) => p.id}
        loading={list.isLoading}
        error={list.isError ? apiErrorMessage(list.error) : null}
        onRetry={() => list.refetch()}
        empty={<EmptyState icon={MapPinned} title="No geo policies yet" description="Create a policy for each way of working: office, work from home, hybrid, anywhere or field." />}
      />
      <PolicyDrawer id={view} onClose={() => setView(null)} />
      <ConfirmDialog
        open={!!del}
        onClose={() => setDel(null)}
        tone="danger"
        loading={remove.isPending}
        title={`Delete ${del?.name ?? 'policy'}?`}
        message={`${del?.employee_count ?? 0} employee(s) on this policy will fall back to the default for their work preference. Past attendance is not changed.`}
        confirmLabel="Delete"
        onConfirm={() => del && remove.mutate(del.id)}
      />
    </div>
  );
}

function ConfigList({ v, mode, names }: { v: GeoPolicyVersion; mode: GeoPolicyMode; names: Record<string, string> }) {
  const c = v.config;
  return (
    <DescriptionList
      items={[
        { label: 'Effective from', value: v.effective_from },
        { label: 'Locations', value: c.location_ids.map((i) => names[i] ?? i).join(', ') || '—', hidden: mode === 'work_from_home' },
        { label: 'Punch in', value: RULE[c.punch_in_rule] },
        { label: 'Punch out', value: RULE[c.punch_out_rule] },
        { label: 'Device', value: DEVICE[c.device] },
        { label: 'GPS accuracy', value: `${c.gps_accuracy_m} m or better` },
        { label: 'Auto punch-out', value: c.auto_punch_out.enabled ? `After ${c.auto_punch_out.outside_minutes} min outside` : 'Off' },
        { label: 'Office days', value: (c.hybrid?.office_days ?? []).map((d) => DAY[d]).join(', ') || '—', hidden: mode !== 'hybrid' },
        { label: 'Home radius', value: `${c.home_radius_m} m`, hidden: mode !== 'work_from_home' && mode !== 'hybrid' },
        { label: 'Outside punches', value: c.allow_outside_with_flag ? 'Allowed, flagged for approval' : 'Rejected' },
        { label: 'Published', value: v.published_at ? formatDateTime(v.published_at) : 'Draft' },
      ]}
    />
  );
}

function PolicyDrawer({ id, onClose }: { id: string | null; onClose: () => void }) {
  const q = useGeoPolicy(id ?? undefined);
  const p = q.data;
  const names = Object.fromEntries((p?.fences ?? []).map((l) => [l.id, l.name]));
  return (
    <Drawer open={!!id} onClose={onClose} title={p ? p.name : 'Geo policy'} width="lg">
      {q.isLoading && <p className="text-sm text-ink-muted">Loading…</p>}
      {q.isError && <p className="text-sm text-red-600">{apiErrorMessage(q.error)}</p>}
      {p && (
        <div className="space-y-5">
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone={MODE_TONE[p.mode]}>{MODE_INFO[p.mode].label}</Badge>
            <VersionLabel p={p} />
            <StatusBadge status={p.status} />
            <span className="text-xs text-ink-muted">{p.employee_count} employee(s)</span>
          </div>
          {p.description && <p className="text-sm text-ink-soft">{p.description}</p>}
          {p.versions.map((v) => (
            <section key={v.version} className="rounded-lg border border-slate-200 p-4">
              <h4 className="mb-3 flex items-center gap-2 text-sm font-semibold text-ink">
                Version {v.version} <StatusBadge status={v.status} />
              </h4>
              <ConfigList v={v} mode={p.mode} names={names} />
            </section>
          ))}
        </div>
      )}
    </Drawer>
  );
}
