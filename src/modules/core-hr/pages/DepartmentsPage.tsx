import { Fragment, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Building2, ChevronDown, ChevronRight, CornerDownRight, Pencil, Plus, Users } from 'lucide-react';
import { usePermissions } from '@/auth/store';
import { useDepartments, useEmployeeOptions, useFacilities, toOptions, type Department } from '@/api/lookups';
import { Badge, Button, Card, EmptyState, ErrorState, PageHeader, SearchInput, Select, Skeleton, StatusBadge } from '@/components/ui';
import { cn } from '@/lib/utils';
import { MasterModal } from './OrganisationPage';

type ModalState = { record?: Partial<Department> } | null;

export default function DepartmentsPage() {
  const { can } = usePermissions();
  const canEdit = can(['org.edit', 'admin.master.manage']);
  const [q, setQ] = useState('');
  const [facility, setFacility] = useState('');
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [modal, setModal] = useState<ModalState>(null);
  const facilities = useFacilities();
  const departments = useDepartments();
  const people = useEmployeeOptions({});

  const names = useMemo(() => new Map((people.data ?? []).map((e) => [e.id, e.name])), [people.data]);
  const facName = useMemo(() => new Map((facilities.data ?? []).map((f) => [f.id, f.name])), [facilities.data]);

  const all = useMemo(() => (departments.data ?? []).filter((d) => !facility || d.facility_id === facility), [departments.data, facility]);
  const byId = useMemo(() => new Map(all.map((d) => [d.id, d])), [all]);
  const children = useMemo(() => {
    const m = new Map<string, Department[]>();
    all.forEach((d) => d.parent_department_id && byId.has(d.parent_department_id) && m.set(d.parent_department_id, [...(m.get(d.parent_department_id) ?? []), d]));
    m.forEach((v) => v.sort((a, b) => a.name.localeCompare(b.name)));
    return m;
  }, [all, byId]);
  const roots = useMemo(() => all.filter((d) => !d.parent_department_id || !byId.has(d.parent_department_id)).sort((a, b) => a.name.localeCompare(b.name)), [all, byId]);

  const term = q.trim().toLowerCase();
  const matches = (d: Department) => !term || d.name.toLowerCase().includes(term) || d.code?.toLowerCase().includes(term);
  /** A node is shown when it or any descendant matches the search. */
  const visible = (d: Department): boolean => matches(d) || (children.get(d.id) ?? []).some(visible);
  const shownRoots = roots.filter(visible);
  const total = (d: Department): number => (d.employee_count ?? 0) + (children.get(d.id) ?? []).reduce((a, c) => a + total(c), 0);
  const subCount = all.filter((d) => d.parent_department_id && byId.has(d.parent_department_id)).length;

  const actions = (d: Department) =>
    canEdit && (
      <div className="flex justify-end gap-1">
        <Button variant="ghost" size="icon" aria-label={`Add sub-department under ${d.name}`} title="Add sub-department" onClick={() => setModal({ record: { facility_id: d.facility_id, parent_department_id: d.id } })}>
          <Plus className="h-4 w-4" />
        </Button>
        <Button variant="ghost" size="icon" aria-label={`Edit ${d.name}`} onClick={() => setModal({ record: d })}>
          <Pencil className="h-4 w-4" />
        </Button>
      </div>
    );

  const renderRow = (d: Department, depth: number): JSX.Element | null => {
    if (!visible(d)) return null;
    const kids = (children.get(d.id) ?? []).filter(visible);
    const expanded = term ? true : !!open[d.id];
    return (
      <Fragment key={d.id}>
        <tr className={cn(depth > 0 && 'bg-slate-50/60')}>
          <td className="px-3 py-2.5">
            <div className="flex items-center gap-1.5" style={{ paddingLeft: depth * 20 }}>
              {kids.length ? (
                <button className="rounded p-0.5 text-ink-muted hover:bg-slate-100" aria-label={expanded ? 'Collapse' : 'Expand'} aria-expanded={expanded} onClick={() => setOpen((o) => ({ ...o, [d.id]: !expanded }))}>
                  {expanded ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
                </button>
              ) : depth > 0 ? (
                <CornerDownRight className="h-4 w-4 text-slate-300" aria-hidden />
              ) : (
                <span className="w-5" />
              )}
              <div className="min-w-0">
                <p className={cn('truncate font-medium text-ink', term && matches(d) && 'text-brand-700')}>{d.name}</p>
                <p className="text-xs text-ink-muted">
                  {d.code}
                  {kids.length ? ` · ${kids.length} sub-department${kids.length > 1 ? 's' : ''}` : ''}
                </p>
              </div>
            </div>
          </td>
          <td className="hidden px-3 py-2.5 text-ink-soft md:table-cell">{facName.get(d.facility_id) ?? '—'}</td>
          <td className="hidden px-3 py-2.5 capitalize text-ink-soft sm:table-cell">
            {d.type}
            {d.clinical ? <Badge tone="teal" className="ml-1.5">clinical</Badge> : null}
          </td>
          <td className="hidden px-3 py-2.5 text-ink-soft lg:table-cell">{d.head_id ? names.get(d.head_id) ?? '—' : '—'}</td>
          <td className="px-3 py-2.5 text-right">
            <Link to={`/employees?department=${d.id}`} className="inline-flex items-center gap-1 text-brand-600 hover:underline" title={kids.length ? `${total(d)} including sub-departments` : undefined}>
              <Users className="h-3.5 w-3.5" /> {d.employee_count ?? 0}
            </Link>
          </td>
          <td className="hidden px-3 py-2.5 sm:table-cell">
            <StatusBadge status={d.status} tone={d.status === 'inactive' ? 'gray' : 'green'} />
          </td>
          <td className="px-2 py-2.5">{actions(d)}</td>
        </tr>
        {expanded && kids.map((k) => renderRow(k, depth + 1))}
      </Fragment>
    );
  };

  return (
    <div className="min-w-0">
      <PageHeader
        title="Departments"
        subtitle={departments.data ? `${roots.length} departments · ${subCount} sub-departments` : 'Departments and sub-departments across facilities.'}
        actions={
          canEdit && (
            <Button icon={<Plus className="h-4 w-4" />} onClick={() => setModal({ record: facility ? { facility_id: facility } : undefined })}>
              Add department
            </Button>
          )
        }
      />

      <Card className="mb-4">
        <div className="flex flex-col gap-3 sm:flex-row">
          <SearchInput value={q} onChange={setQ} placeholder="Search department or code" className="min-w-0 flex-1" />
          {(facilities.data?.length ?? 0) > 1 && (
            <Select aria-label="Facility" className="sm:w-64" value={facility} onChange={(e) => setFacility(e.target.value)} options={toOptions(facilities.data)} placeholder="All facilities" />
          )}
          {!term && roots.some((r) => children.has(r.id)) && (
            <Button
              variant="outline"
              onClick={() => {
                const anyOpen = Object.values(open).some(Boolean);
                setOpen(anyOpen ? {} : Object.fromEntries([...children.keys()].map((k) => [k, true])));
              }}
            >
              {Object.values(open).some(Boolean) ? 'Collapse all' : 'Expand all'}
            </Button>
          )}
        </div>
      </Card>

      {departments.isLoading ? (
        <Skeleton className="h-72 w-full" />
      ) : departments.error ? (
        <ErrorState onRetry={departments.refetch} />
      ) : !shownRoots.length ? (
        <Card>
          <EmptyState icon={Building2} title={term ? 'No matching departments' : 'No departments yet'} action={canEdit && !term ? <Button onClick={() => setModal({})}>Add department</Button> : undefined} />
        </Card>
      ) : (
        <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-card">
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-slate-200 text-sm">
              <thead className="bg-slate-50">
                <tr className="text-left text-xs font-semibold uppercase tracking-wide text-ink-muted">
                  <th className="px-3 py-2.5">Department</th>
                  <th className="hidden px-3 py-2.5 md:table-cell">Facility</th>
                  <th className="hidden px-3 py-2.5 sm:table-cell">Type</th>
                  <th className="hidden px-3 py-2.5 lg:table-cell">Head</th>
                  <th className="px-3 py-2.5 text-right">Staff</th>
                  <th className="hidden px-3 py-2.5 sm:table-cell">Status</th>
                  <th className="px-2 py-2.5">
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">{shownRoots.map((d) => renderRow(d, 0))}</tbody>
            </table>
          </div>
        </div>
      )}

      {modal && <MasterModal kind="department" record={modal.record} facilityId={facility || undefined} onClose={() => setModal(null)} />}
    </div>
  );
}
