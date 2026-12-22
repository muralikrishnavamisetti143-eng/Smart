import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Copy, KeyRound, Lock, Plus } from 'lucide-react';
import { Badge, Button, Card, DataTable, EmptyState, ErrorState, FilterBar, PageHeader, SearchInput, Skeleton, Tabs, type Column } from '@/components/ui';
import { useFacilities } from '@/api/lookups';
import { apiErrorMessage } from '@/lib/http';
import { cn, titleCase } from '@/lib/utils';
import { usePermissionCatalogue, useRoles } from '../api';
import { ActiveBadge, AdminCrumbs } from '../components/common';
import { RoleEditor } from './RoleEditorPage';
import type { AdminRole } from '../types';

export default function RolesPage() {
  const nav = useNavigate();
  const [tab, setTab] = useState<'roles' | 'add' | 'matrix'>('roles');
  const [q, setQ] = useState('');
  const { data, isLoading, error, refetch } = useRoles();
  const facs = useFacilities();
  const rows = (data ?? []).filter((r) => !q || `${r.name} ${r.description ?? ''}`.toLowerCase().includes(q.toLowerCase()));

  const columns: Column<AdminRole>[] = [
    {
      key: 'name',
      header: 'Role',
      cell: (r) => (
        <div>
          <p className="flex items-center gap-1.5 font-medium text-ink">
            {r.system && <Lock className="h-3.5 w-3.5 text-ink-muted" aria-label="System role" />}
            {r.name}
            {r.default_for_new_users && <Badge tone="blue">Default for new users</Badge>}
          </p>
          {r.description && <p className="max-w-md text-xs text-ink-muted">{r.description}</p>}
        </div>
      ),
    },
    { key: 'type', header: 'Type', cell: (r) => <Badge tone={r.system ? 'gray' : 'purple'}>{r.system ? 'System' : r.cloned_from ? 'Custom (cloned)' : 'Custom'}</Badge> },
    { key: 'perms', header: 'Permissions', align: 'right', cell: (r) => (r.permissions.includes('*') ? <Badge tone="red">All</Badge> : r.permissions.length) },
    {
      key: 'scope',
      header: 'Data scope',
      cell: (r) => (
        <span className="text-xs">
          {titleCase(r.data_scope)}
          {r.facility_scope.length > 0 && <span className="text-ink-muted"> · {r.facility_scope.map((f) => facs.data?.find((x) => x.id === f)?.code ?? f).join(', ')}</span>}
        </span>
      ),
    },
    { key: 'users', header: 'Users', align: 'right', cell: (r) => r.user_count },
    { key: 'status', header: 'Status', cell: (r) => <ActiveBadge active={r.active} /> },
    {
      key: 'a',
      header: <span className="sr-only">Actions</span>,
      align: 'right',
      cell: (r) => (
        <Button
          size="sm"
          variant="ghost"
          icon={<Copy className="h-3.5 w-3.5" />}
          onClick={(e) => {
            e.stopPropagation();
            nav(`/admin/roles/new?clone=${r.id}`);
          }}
        >
          Clone
        </Button>
      ),
    },
  ];

  return (
    <div>
      <PageHeader
        breadcrumbs={<AdminCrumbs items={[{ label: 'Roles & permissions' }]} />}
        title="Roles & permissions"
        subtitle="System roles ship with the product and are read-only — clone one to customise. You can only grant permissions you hold yourself."
        actions={
          <Button icon={<Plus className="h-4 w-4" />} onClick={() => setTab('add')}>
            Add Custom Role
          </Button>
        }
      />
      <Tabs
        className="mb-4"
        value={tab}
        onChange={(k) => setTab(k as 'roles' | 'add' | 'matrix')}
        tabs={[
          { key: 'roles', label: 'Select Role', count: data?.length },
          { key: 'add', label: 'Add Custom Role' },
          { key: 'matrix', label: 'Role × module matrix' },
        ]}
      />
      {tab === 'roles' ? (
        <>
          <FilterBar>
            <SearchInput value={q} onChange={setQ} placeholder="Search roles" className="w-60" />
          </FilterBar>
          <DataTable
            columns={columns}
            rows={rows}
            rowKey={(r) => r.id}
            loading={isLoading}
            error={error ? apiErrorMessage(error) : null}
            onRetry={() => refetch()}
            onRowClick={(r) => nav(`/admin/roles/${r.id}`)}
            empty={<EmptyState icon={KeyRound} title="No roles match" />}
          />
        </>
      ) : tab === 'add' ? (
        <RoleEditor id="new" embedded onCancel={() => setTab('roles')} />
      ) : (
        <Matrix roles={data ?? []} loading={isLoading} />
      )}
    </div>
  );
}

function Matrix({ roles, loading }: { roles: AdminRole[]; loading: boolean }) {
  const cat = usePermissionCatalogue();
  if (loading || cat.isLoading) return <Skeleton className="h-96 w-full" />;
  if (cat.error)
    return (
      <Card>
        <ErrorState message={apiErrorMessage(cat.error)} onRetry={() => cat.refetch()} />
      </Card>
    );
  const active = roles.filter((r) => r.active);
  return (
    <Card padded={false}>
      <div className="overflow-x-auto">
        <table className="min-w-full text-xs">
          <thead className="bg-slate-50">
            <tr>
              <th scope="col" className="sticky left-0 z-10 bg-slate-50 px-3 py-2 text-left font-semibold uppercase tracking-wide text-ink-muted">
                Module
              </th>
              {active.map((r) => (
                <th key={r.id} scope="col" className="min-w-[90px] px-2 py-2 text-center font-semibold text-ink-soft">
                  {r.name}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {cat.data!.modules.map((m) => (
              <tr key={m.module}>
                <th scope="row" className="sticky left-0 bg-white px-3 py-1.5 text-left font-medium text-ink">
                  {m.label}
                  <span className="ml-1 text-ink-muted">({m.permissions.length})</span>
                </th>
                {active.map((r) => {
                  const all = r.permissions.includes('*');
                  const n = all ? m.permissions.length : m.permissions.filter((p) => r.permissions.includes(p.code)).length;
                  const pct = n / m.permissions.length;
                  return (
                    <td key={r.id} className="px-2 py-1.5 text-center">
                      <span
                        className={cn('inline-block min-w-[44px] rounded px-1.5 py-0.5 tabular-nums', pct === 1 ? 'bg-emerald-100 text-emerald-800' : pct > 0 ? 'bg-amber-50 text-amber-800' : 'text-slate-300')}
                        title={`${n} of ${m.permissions.length}`}
                      >
                        {pct === 1 ? 'Full' : n > 0 ? `${n}/${m.permissions.length}` : '—'}
                      </span>
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="border-t border-slate-100 px-3 py-2 text-xs text-ink-muted">Full = every permission in the module · n/m = partial · — = none. Inactive roles are hidden.</p>
    </Card>
  );
}
