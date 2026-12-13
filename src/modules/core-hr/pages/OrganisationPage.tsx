import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { Building2, ChevronDown, ChevronRight, Pencil, Plus, Settings2, Users } from 'lucide-react';
import { useApiMutation } from '@/lib/query';
import { usePermissions } from '@/auth/store';
import { useDepartments, useDesignations, useEmployeeOptions, useFacilities, useGrades, employeeOptions, toOptions, type Department } from '@/api/lookups';
import { Avatar, Badge, Button, Card, CardHeader, Checkbox, DataTable, EmptyState, ErrorState, Field, FormGrid, Input, Modal, PageHeader, Select, Skeleton, StatusBadge, Tabs } from '@/components/ui';
import { orgApi, useOrgChart, type MasterKind } from '../api';
import type { OrgChartNode } from '../types';

function ChartNode({ node, depth = 0 }: { node: OrgChartNode; depth?: number }) {
  const [open, setOpen] = useState(depth < 1);
  return (
    <li className="relative">
      <div className="flex items-center gap-2 py-1.5">
        {node.reports.length ? (
          <button onClick={() => setOpen((v) => !v)} className="rounded p-0.5 text-ink-muted hover:bg-slate-100" aria-label={open ? 'Collapse' : 'Expand'} aria-expanded={open}>
            {open ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
          </button>
        ) : (
          <span className="w-5" />
        )}
        <Link to={`/employees/${node.id}`} className="flex min-w-0 items-center gap-2.5 rounded-lg border border-slate-200 bg-white px-3 py-2 shadow-sm hover:border-brand-300">
          <Avatar name={node.name} size="sm" />
          <span className="min-w-0">
            <span className="block truncate text-sm font-medium text-ink">{node.name}</span>
            <span className="block truncate text-xs text-ink-muted">
              {node.designation} · {node.department}
            </span>
          </span>
          {node.reports.length > 0 && <Badge tone="gray">{node.reports.length}</Badge>}
        </Link>
      </div>
      {open && node.reports.length > 0 && (
        <ul className="ml-7 border-l border-dashed border-slate-300 pl-3">
          {node.reports.map((r) => (
            <ChartNode key={r.id} node={r} depth={depth + 1} />
          ))}
        </ul>
      )}
    </li>
  );
}

export function MasterModal({ kind, record, onClose, facilityId, onSaved }: { kind: MasterKind | null; record: any; onClose: () => void; facilityId?: string; onSaved?: (r: { id?: string }) => void }) {
  const qc = useQueryClient();
  const facilities = useFacilities();
  const [v, setV] = useState<any>(record ?? { facility_id: facilityId });
  const heads = useEmployeeOptions({ facility_id: v.facility_id });
  const departments = useDepartments(v.facility_id);
  const save = useApiMutation(
    async () => orgApi.saveMaster(kind!, record, v),
    { success: 'Saved', onSuccess: (r: any) => { qc.invalidateQueries({ queryKey: ['org'] }); onSaved?.(r ?? {}); onClose(); } },
  );
  if (!kind) return null;
  const s = (k: string) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setV({ ...v, [k]: e.target.type === 'checkbox' ? (e.target as HTMLInputElement).checked : e.target.value });
  return (
    <Modal
      open
      onClose={onClose}
      title={`${record?.id ? 'Edit' : 'Add'} ${kind}`}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button loading={save.isPending} disabled={!v.name} onClick={() => save.mutate(undefined)}>Save</Button>
        </>
      }
    >
      <FormGrid>
        <Field label="Name" required><Input value={v.name ?? ''} onChange={s('name')} /></Field>
        <Field label="Code" required={kind !== 'designation'}><Input value={v.code ?? ''} onChange={s('code')} disabled={!!record?.id && kind === 'department'} /></Field>
        {kind === 'department' && (
          <>
            <Field label="Facility" required><Select value={v.facility_id ?? ''} onChange={s('facility_id')} options={toOptions(facilities.data)} placeholder="Select" disabled={!!record?.id} /></Field>
            <Field label="Type"><Select value={v.type ?? 'ward'} onChange={s('type')} options={['ward', 'ICU', 'OT', 'emergency', 'radiology', 'lab', 'pharmacy', 'opd', 'admin', 'support'].map((t) => ({ value: t, label: t }))} /></Field>
            <Field label="Parent department"><Select value={v.parent_department_id ?? ''} onChange={s('parent_department_id')} options={toOptions(departments.data?.filter((d) => d.id !== record?.id))} placeholder="None (top level)" /></Field>
            <Field label="Department head"><Select value={v.head_id ?? ''} onChange={s('head_id')} options={employeeOptions(heads.data)} placeholder="Not assigned" /></Field>
            <Checkbox label="Clinical department" checked={!!v.clinical} onChange={s('clinical')} />
          </>
        )}
        {kind === 'designation' && (
          <>
            <Field label="Cadre"><Select value={v.cadre ?? 'admin'} onChange={s('cadre')} options={['doctor', 'nurse', 'technician', 'admin', 'support'].map((t) => ({ value: t, label: t }))} /></Field>
            <Checkbox label="Clinical designation (requires licence verification)" checked={!!v.clinical} onChange={s('clinical')} />
          </>
        )}
        {kind === 'grade' && (
          <>
            <Field label="Band"><Input value={v.band ?? ''} onChange={s('band')} /></Field>
            <Field label="Rank"><Input type="number" value={v.rank ?? ''} onChange={s('rank')} /></Field>
          </>
        )}
      </FormGrid>
    </Modal>
  );
}

export function OrganisationPage() {
  const { can } = usePermissions();
  const [tab, setTab] = useState('structure');
  const [facility, setFacility] = useState('');
  const [modal, setModal] = useState<{ kind: MasterKind; record?: any } | null>(null);
  const facilities = useFacilities();
  const departments = useDepartments();
  const designations = useDesignations();
  const grades = useGrades();
  const chart = useOrgChart(facility || undefined);
  const qc = useQueryClient();
  const canEdit = can(['org.edit', 'admin.master.manage']);

  const toggle = useApiMutation(
    async ({ kind, id, status }: { kind: MasterKind; id: string; status: 'active' | 'inactive' }) => orgApi.setStatus(kind, id, status),
    { success: 'Status updated', onSuccess: () => qc.invalidateQueries({ queryKey: ['org'] }) },
  );

  const byFacility = useMemo(() => {
    const map: Record<string, Department[]> = {};
    (departments.data ?? []).forEach((d) => (map[d.facility_id] ??= []).push(d));
    return map;
  }, [departments.data]);

  return (
    <div>
      <PageHeader
        title="Organisation"
        subtitle="Group → facilities → departments → designations and grades, and the reporting hierarchy."
        actions={
          can('admin.facilities.manage') && (
            <Link to="/admin">
              <Button variant="outline" icon={<Settings2 className="h-4 w-4" />}>Facility setup</Button>
            </Link>
          )
        }
      />
      <Tabs
        className="mb-6"
        value={tab}
        onChange={setTab}
        tabs={[
          { key: 'structure', label: 'Structure' },
          { key: 'chart', label: 'Org chart' },
          { key: 'designations', label: 'Designations', count: designations.data?.length },
          { key: 'grades', label: 'Grades', count: grades.data?.length },
        ]}
      />

      {tab === 'structure' && (
        <div className="space-y-6">
          {canEdit && (
            <div className="flex justify-end">
              <Button icon={<Plus className="h-4 w-4" />} onClick={() => setModal({ kind: 'department' })}>Add department</Button>
            </div>
          )}
          {facilities.isLoading || departments.isLoading ? (
            <Skeleton className="h-64 w-full" />
          ) : facilities.error ? (
            <ErrorState onRetry={facilities.refetch} />
          ) : (
            facilities.data?.map((f) => (
              <Card key={f.id} padded={false}>
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 px-5 py-4">
                  <div className="flex items-center gap-3">
                    <span className="rounded-lg bg-brand-50 p-2 text-brand-600"><Building2 className="h-5 w-5" /></span>
                    <div>
                      <p className="font-semibold text-ink">{f.name} <span className="text-xs font-normal text-ink-muted">({f.code})</span></p>
                      <p className="text-xs text-ink-muted">{f.address}</p>
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <StatusBadge status={f.status} />
                    <Badge tone="blue">{byFacility[f.id]?.length ?? 0} departments</Badge>
                  </div>
                </div>
                <div className="grid gap-3 p-5 sm:grid-cols-2 xl:grid-cols-3">
                  {(byFacility[f.id] ?? []).map((d) => (
                    <div key={d.id} className="rounded-lg border border-slate-200 p-3">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <p className="truncate text-sm font-medium text-ink">{d.name}</p>
                          <p className="text-xs text-ink-muted">{d.code} · {d.type}{d.clinical ? ' · clinical' : ''}</p>
                        </div>
                        {canEdit && (
                          <button className="rounded p-1 text-ink-muted hover:bg-slate-100" onClick={() => setModal({ kind: 'department', record: d })} aria-label={`Edit ${d.name}`}>
                            <Pencil className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>
                      <div className="mt-2 flex items-center justify-between">
                        <Link to={`/employees?department=${d.id}`} className="inline-flex items-center gap-1 text-xs text-brand-600 hover:underline">
                          <Users className="h-3.5 w-3.5" /> {d.employee_count ?? 0} staff
                        </Link>
                        {d.status === 'inactive' ? <StatusBadge status="inactive" tone="gray" /> : null}
                      </div>
                    </div>
                  ))}
                  {!byFacility[f.id]?.length && <p className="text-sm text-ink-muted">No departments yet.</p>}
                </div>
              </Card>
            ))
          )}
        </div>
      )}

      {tab === 'chart' && (
        <Card>
          <CardHeader
            title="Reporting hierarchy"
            subtitle="Expand a manager to see direct reports."
            actions={<Select value={facility} onChange={(e) => setFacility(e.target.value)} options={toOptions(facilities.data)} placeholder="All facilities" aria-label="Facility" />}
          />
          {chart.isLoading ? (
            <Skeleton className="h-64 w-full" />
          ) : chart.error ? (
            <ErrorState onRetry={chart.refetch} />
          ) : chart.data?.length ? (
            <ul className="overflow-x-auto">{chart.data.map((n) => <ChartNode key={n.id} node={n} />)}</ul>
          ) : (
            <EmptyState title="No reporting lines" />
          )}
        </Card>
      )}

      {(tab === 'designations' || tab === 'grades') && (
        <div>
          {canEdit && (
            <div className="mb-4 flex justify-end">
              <Button icon={<Plus className="h-4 w-4" />} onClick={() => setModal({ kind: tab === 'designations' ? 'designation' : 'grade' })}>
                Add {tab === 'designations' ? 'designation' : 'grade'}
              </Button>
            </div>
          )}
          <DataTable<any>
            rows={(tab === 'designations' ? designations.data : grades.data) as any[]}
            loading={tab === 'designations' ? designations.isLoading : grades.isLoading}
            rowKey={(r) => r.id}
            columns={[
              { key: 'name', header: 'Name', cell: (r) => <span className="font-medium text-ink">{r.name}</span> },
              { key: 'code', header: 'Code', cell: (r) => r.code ?? '—' },
              tab === 'designations'
                ? { key: 'cadre', header: 'Cadre', cell: (r) => <span className="capitalize">{r.cadre}{r.clinical ? ' · clinical' : ''}</span> }
                : { key: 'band', header: 'Band', cell: (r) => r.band },
              { key: 'status', header: 'Status', cell: (r) => <StatusBadge status={r.status ?? 'active'} /> },
              {
                key: 'actions',
                header: '',
                align: 'right',
                cell: (r) =>
                  canEdit && (
                    <div className="flex justify-end gap-1">
                      <Button size="sm" variant="ghost" onClick={() => setModal({ kind: tab === 'designations' ? 'designation' : 'grade', record: r })}>Edit</Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => toggle.mutate({ kind: tab === 'designations' ? 'designation' : 'grade', id: r.id, status: (r.status ?? 'active') === 'active' ? 'inactive' : 'active' })}
                      >
                        {(r.status ?? 'active') === 'active' ? 'Deactivate' : 'Activate'}
                      </Button>
                    </div>
                  ),
              },
            ]}
          />
          <p className="mt-2 text-xs text-ink-muted">Values in use cannot be deleted — deactivate them instead (blocked while employees still reference them).</p>
        </div>
      )}

      {modal && <MasterModal kind={modal.kind} record={modal.record} onClose={() => setModal(null)} />}
    </div>
  );
}
